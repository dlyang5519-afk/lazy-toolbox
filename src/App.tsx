import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Monitor, Moon, QrCode, Settings, Sun } from 'lucide-react';
import { api } from './api';
import { getTodayKey } from './lib/format';
import { playGentleChime } from './lib/sound';
import { compressImageFile } from './lib/imageCompress';
import { extractAudioInBrowser } from './lib/audioExtract';
import {
  enqueueOfflineFile,
  enqueueOfflineText,
  removeOfflineQueueItem,
} from './lib/offlineClipQueue';
import {
  DEFAULT_SETTINGS,
  createLocalId,
  getServerOrigin,
  isAndroidShell,
  loadOfflineSnapshot,
  resolveServerUrl,
  saveOfflineSnapshot,
  setServerOrigin,
} from './lib/offlineStore';
import { useToolboxSync } from './hooks/useToolboxSync';
import type {
  ApkInfo,
  AppSettings,
  ClipItem,
  DueReminderEvent,
  ModuleId,
  NetworkSnapshot,
  Reminder,
  SoftwareItem,
  ThemePreference,
} from './types';
import { Sidebar } from './components/Sidebar';
import { MobileTabBar } from './components/MobileTabBar';
import {
  GlobalDropOverlay,
  type DropContentKind,
  type DropZoneTarget,
} from './components/GlobalDropOverlay';
import { ReminderAlertBar } from './components/ReminderAlertBar';
import { LanConnectModal } from './components/LanConnectModal';
import { SettingsModal } from './components/SettingsModal';
import { FilePreviewModal } from './components/FilePreviewModal';
import { ToastHost, type ToastItem } from './components/ToastHost';
import { RemindersView } from './modules/RemindersView';
import { ClipboardView } from './modules/ClipboardView';
import { ImageCompressView } from './modules/ImageCompressView';
import { MediaExtractView } from './modules/MediaExtractView';
import { SoftwareHubView } from './modules/SoftwareHubView';

function readInitialTheme(): ThemePreference {
  try {
    const saved = localStorage.getItem('lazybox.theme');
    if (saved === 'light' || saved === 'dark' || saved === 'system') return saved;
  } catch {
    // ignore
  }
  return 'system';
}

function detectDropKind(dt: DataTransfer | null): DropContentKind {
  const items = Array.from(dt?.items || []);
  if (items.length === 0) return 'other';
  const types = items.map((it) => (it.type || '').toLowerCase());
  if (types.every((t) => t.startsWith('image/'))) return 'image';
  if (types.some((t) => t.startsWith('video/'))) return 'video';
  return 'other';
}

export function App() {
  const initialSnap = useMemo(() => loadOfflineSnapshot(), []);
  const androidMode = useMemo(() => isAndroidShell(), []);

  const [activeModule, setActiveModule] = useState<ModuleId>('reminders');
  const [theme, setTheme] = useState<ThemePreference>(readInitialTheme);
  const [pcOrigin, setPcOrigin] = useState<string>(() => getServerOrigin());

  const [reminders, setReminders] = useState<Reminder[]>(initialSnap.reminders);
  const [waterLogs, setWaterLogs] = useState<Record<string, number>>(initialSnap.waterLogs);
  const [clips, setClips] = useState<ClipItem[]>(initialSnap.clips);
  const [software, setSoftware] = useState<SoftwareItem[]>(initialSnap.software);
  const [settings, setSettings] = useState<AppSettings>(initialSnap.settings || DEFAULT_SETTINGS);
  const [network, setNetwork] = useState<NetworkSnapshot | null>(null);
  const [apkInfo, setApkInfo] = useState<ApkInfo | null>(null);

  const [qrOpen, setQrOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [previewClip, setPreviewClip] = useState<ClipItem | null>(null);
  const [alerts, setAlerts] = useState<DueReminderEvent[]>([]);
  const dueAlert = alerts[0] || null;
  const dismissAlert = () => setAlerts(items => items.slice(1));
  const [dropOverlay, setDropOverlay] = useState(false);
  const [dropKind, setDropKind] = useState<DropContentKind>('other');
  const [compressIncoming, setCompressIncoming] = useState<File[]>([]);
  const [mediaIncoming, setMediaIncoming] = useState<File[]>([]);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const dragCounterRef = useRef(0);
  const toastSeqRef = useRef(1);
  const remindersRef = useRef(reminders);
  const waterLogsRef = useRef(waterLogs);
  const settingsRef = useRef(settings);

  useEffect(() => { remindersRef.current = reminders; }, [reminders]);
  useEffect(() => { waterLogsRef.current = waterLogs; }, [waterLogs]);
  useEffect(() => { settingsRef.current = settings; }, [settings]);

  useEffect(() => {
    saveOfflineSnapshot({ reminders: remindersRef.current, waterLogs: waterLogsRef.current, clips, software, settings });
  }, [clips, software, settings]);

  const pushToast = useCallback(
    (
      message: string,
      tone: 'info' | 'success' | 'error' = 'info',
      extra?: { actionLabel?: string; onAction?: () => void }
    ) => {
      const id = toastSeqRef.current++;
      setToasts((prev) => [...prev.slice(-2), { id, message, tone, ...extra }]);
      setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 3200);
    },
    []
  );

  const triggerDueAlert = useCallback((payload: DueReminderEvent) => {
    setAlerts(items => items.some(item => item.reminderId === payload.reminderId &&
      item.slotKey === payload.slotKey) ? items : [...items, payload]);
    playGentleChime();
    try { navigator.vibrate?.([200, 100, 200]); } catch { /* ignore */ }
  }, []);

  const {
    connectionStatus,
    setConnectionStatus,
    pendingQueue,
    refreshPendingQueue,
    syncWithServer,
    dispatchReminder,
    dispatchClipUpdate,
    dispatchClipDelete,
    dispatchSettings,
    hasPendingClipEdits,
    applyRemoteClips,
  } = useToolboxSync({
    remindersRef,
    waterLogsRef,
    settingsRef,
    setReminders,
    setWaterLogs,
    setClips,
    setSoftware,
    setSettings,
    setNetwork,
    setApkInfo,
    setAlerts,
    triggerDueAlert,
    pushToast,
    setPcOrigin,
  });

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try { localStorage.setItem('lazybox.theme', theme); } catch { /* ignore */ }
  }, [theme]);

  const cycleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'system' ? 'light' : prev === 'light' ? 'dark' : 'system'));
  }, []);

  const handleUploadFiles = useCallback(
    async (files: File[]) => {
      const isNetErr = (err: unknown) => {
        const status = (err as { status?: number })?.status;
        return !(typeof status === 'number' && status >= 400 && status < 500);
      };
      let queued = 0;
      let okCount = 0;
      let wentOffline = connectionStatus === 'offline';

      for (const file of files) {
        const opId = createLocalId('q');
        if (wentOffline) {
          try {
            await enqueueOfflineFile(file, opId);
            queued += 1;
          } catch (err) {
            pushToast((err as Error).message, 'error');
          }
          continue;
        }
        try {
          const { clip } = await api.uploadClipFile(file, file.name, '', opId);
          if (clip) setClips((prev) => [clip, ...prev.filter((c) => c.id !== clip.id)]);
          okCount += 1;
        } catch (err) {
          if (isNetErr(err)) {
            wentOffline = true;
            setConnectionStatus('offline');
            try {
              await enqueueOfflineFile(file, opId);
              queued += 1;
            } catch (qErr) {
              pushToast((qErr as Error).message, 'error');
            }
          } else {
            pushToast(`上传失败：${(err as Error).message}`, 'error');
          }
        }
      }

      if (queued > 0) {
        await refreshPendingQueue();
        pushToast(`已暂存 ${queued} 个文件，电脑开机自动同步`, 'success');
      }
      if (okCount > 0) {
        pushToast(
          okCount === 1 ? '已存入中转站' : `已存入 ${okCount} 个文件到中转站`,
          'success',
          activeModule !== 'clipboard' ? { actionLabel: '去查看', onAction: () => setActiveModule('clipboard') } : undefined
        );
      }
    },
    [activeModule, connectionStatus, pushToast, refreshPendingQueue, setConnectionStatus]
  );

  const handleAddTextClip = useCallback(
    async (text: string) => {
      const opId = createLocalId('q');
      if (connectionStatus === 'offline') {
        await enqueueOfflineText(text, false, opId);
        await refreshPendingQueue();
        pushToast('已暂存，电脑开机自动同步', 'success');
        return;
      }
      try {
        const { clip } = await api.addTextClip(text, false, { opId });
        if (clip) setClips((prev) => [clip, ...prev.filter((c) => c.id !== clip.id)]);
        pushToast('已发送到中转站', 'success');
      } catch (err) {
        const status = (err as { status?: number })?.status;
        if (typeof status === 'number' && status >= 400 && status < 500) {
          pushToast(`发送失败：${(err as Error).message}`, 'error');
          return;
        }
        setConnectionStatus('offline');
        await enqueueOfflineText(text, false, opId);
        await refreshPendingQueue();
        pushToast('电脑暂时离线，已暂存待同步', 'info');
      }
    },
    [connectionStatus, pushToast, refreshPendingQueue, setConnectionStatus]
  );

  useEffect(() => {
    const onPaste = async (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;

      const fileItems = Array.from(e.clipboardData?.items || []).filter((it) => it.kind === 'file');
      if (fileItems.length > 0) {
        const files = fileItems.map((it) => it.getAsFile()).filter((f): f is File => Boolean(f));
        if (files.length > 0) { e.preventDefault(); await handleUploadFiles(files); return; }
      }
      const text = e.clipboardData?.getData('text/plain')?.trim();
      if (text) { e.preventDefault(); await handleAddTextClip(text); }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [handleAddTextClip, handleUploadFiles]);

  useEffect(() => {
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types || []).includes('Files');
    const onDragEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (dragCounterRef.current === 0) setDropKind(detectDropKind(e.dataTransfer));
      dragCounterRef.current += 1;
      setDropOverlay(true);
    };
    const onDragOver = (e: DragEvent) => { if (hasFiles(e)) e.preventDefault(); };
    const onDragLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
      if (dragCounterRef.current === 0) setDropOverlay(false);
    };
    const onDrop = () => { dragCounterRef.current = 0; setDropOverlay(false); };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, []);

  useEffect(() => {
    const off = window.lazyDesktop?.onNavigateModule?.((mod) => {
      if (mod === 'reminders' || mod === 'clipboard' || mod === 'compress' || mod === 'media' || mod === 'software') {
        setActiveModule(mod);
      }
    });
    return () => { off?.(); };
  }, []);

  useEffect(() => {
    const off = window.lazyDesktop?.onReceiveFiles?.(async ({ target, token }) => {
      try {
        const items = await window.lazyDesktop?.consumeDroppedFiles?.(token);
        if (!items || items.length === 0) return;
        const files: File[] = [];
        for (const it of items) {
          const response = await fetch('/api/desktop/drop', { headers: { 'X-Drop-Ticket': it.ticket } });
          if (!response.ok) throw Error('文件不存在或已过期');
          files.push(new File([await response.blob()], it.name, { type: it.mimeType }));
        }
        if (target === 'compress') {
          setActiveModule('compress');
          setCompressIncoming(files);
        } else if (target === 'media') {
          setActiveModule('media');
          setMediaIncoming(files);
        }
      } catch (err) {
        pushToast(`读取拖入文件失败：${(err as Error).message}`, 'error');
      }
    });
    return () => { off?.(); };
  }, [pushToast]);

  const handleGlobalDrop = async (files: File[], target: DropZoneTarget) => {
    dragCounterRef.current = 0;
    setDropOverlay(false);
    if (target === 'clipboard') {
      setActiveModule('clipboard');
      await handleUploadFiles(files);
    } else if (target === 'compress') {
      setActiveModule('compress');
      setCompressIncoming(files);
    } else if (target === 'compress-and-send') {
      pushToast('正在压图并直发中转站…', 'info');
      const compressed: File[] = [];
      for (const f of files) {
        try {
          const res = await compressImageFile(f, { maxSizeMB: 0.5, maxWidthOrHeight: 1920, quality: 0.82, format: 'image/jpeg' });
          URL.revokeObjectURL(res.previewUrl);
          compressed.push(res.file);
        } catch {
          compressed.push(f);
        }
      }
      setActiveModule('clipboard');
      await handleUploadFiles(compressed);
    } else if (target === 'media') {
      setActiveModule('media');
      setMediaIncoming(files);
    } else if (target === 'media-and-send') {
      pushToast('正在抽音频并直发中转站…', 'info');
      setActiveModule('clipboard');
      for (const f of files) {
        try {
          if (connectionStatus === 'online') {
            const res = await api.extractAudio(f, 'mp3', 'standard');
            await api.sendMediaToClip(res.id);
            api.getClips().then((c) => setClips(c.clips)).catch(() => {});
          } else {
            const res = await extractAudioInBrowser(f);
            URL.revokeObjectURL(res.previewUrl);
            await handleUploadFiles([res.file]);
          }
        } catch (err) {
          pushToast((err as Error).message, 'error');
        }
      }
      pushToast('音频已直发中转站', 'success');
    }
  };

  const fetchClipAsFile = async (clip: ClipItem): Promise<File> => {
    if (!clip.storedName) throw new Error('找不到文件');
    const url = resolveServerUrl(`/uploads/${encodeURIComponent(clip.storedName)}`);
    const resp = await fetch(url);
    const blob = await resp.blob();
    return new File([blob], clip.fileName || clip.storedName, { type: clip.mimeType || blob.type });
  };

  const [today, setToday] = useState(() => getTodayKey());
  useEffect(() => {
    let timer: number;
    const update = () => {
      clearTimeout(timer);
      setToday(getTodayKey());
      timer = window.setTimeout(update, new Date().setHours(24, 0, 0, 50) - Date.now());
    };
    update();
    window.addEventListener("focus", update);
    return () => { clearTimeout(timer); window.removeEventListener("focus", update); };
  }, []);
  const pendingCount = useMemo(() => {
    let count = 0;
    for (const rem of reminders) {
      if (!rem.enabled || rem.type !== 'med') continue;
      for (const t of rem.times || []) if (!rem.checkins?.[`${today}|${t}`]) count += 1;
    }
    return count;
  }, [reminders, today]);

  const ThemeIcon = theme === 'light' ? Sun : theme === 'dark' ? Moon : Monitor;

  const handleCheckin = async (reminderId: string, slotKey: string, done: boolean) => {
    dispatchReminder({ kind: 'checkin', reminderId, slotKey, done });
  };

  const handleLogWater = async (delta: number) => {
    dispatchReminder({ kind: 'water', dateKey: getTodayKey(), delta });
  };

  const handleCreateReminder = async (patch: Partial<Reminder>) => {
    dispatchReminder({ kind: 'create', reminderId: createLocalId('rem'), patch });
    pushToast('已添加提醒', 'success');
  };

  const handleUpdateReminder = async (reminderId: string, patch: Partial<Reminder>) => {
    dispatchReminder({ kind: 'update', reminderId, patch });
  };

  const handleDeleteReminder = async (reminderId: string) => {
    dispatchReminder({ kind: 'delete', reminderId });
    pushToast('已删除提醒', 'info');
  };

  const handleAlertComplete = async (alert: DueReminderEvent) => {
    dismissAlert();
    if (alert.isTest) return;
    if (alert.type === 'water') await handleLogWater(1);
    else await handleCheckin(alert.reminderId, alert.slotKey, true);
    pushToast('已打卡', 'success');
  };

  const handleAlertSnooze = async (alert: DueReminderEvent) => {
    dismissAlert();
    if (alert.isTest) return;
    dispatchReminder({ kind: 'snooze', reminderId: alert.reminderId, slotKey: alert.slotKey, minutes: 10 });
    pushToast('10 分钟后再提醒你', 'info');
  };

  const handleSaveSettings = async (patch: Partial<AppSettings>) => {
    dispatchSettings(patch);
  };

  const handleOpenQr = async () => {
    setQrOpen(true);
    if (!androidMode && connectionStatus === 'online') {
      api.network(network?.selectedIp).then(setNetwork).catch(() => {});
      api.apkInfo().then(setApkInfo).catch(() => {});
    }
  };

  const handleSavePcOrigin = async (url: string) => {
    const clean = setServerOrigin(url);
    setPcOrigin(clean);
    const ok = await syncWithServer(false);
    if (ok) setQrOpen(false);
  };

  return (
    <div className="h-full flex overflow-hidden" style={{ backgroundColor: 'var(--bg-canvas)' }}>
      <Sidebar
        activeModule={activeModule}
        onSelect={setActiveModule}
        pendingCount={pendingCount}
        clipCount={clips.length}
        theme={theme}
        onCycleTheme={cycleTheme}
        onOpenQr={handleOpenQr}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <div className="flex-1 min-w-0 flex flex-col h-full">
        <header
          className="md:hidden shrink-0 h-13 px-4 flex items-center justify-between border-b backdrop-blur-md sticky top-0 z-20"
          style={{ backgroundColor: 'color-mix(in srgb, var(--bg-canvas) 90%, transparent)', borderColor: 'var(--border-hairline)' }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-6 h-6 rounded-[7px] flex items-center justify-center shrink-0" style={{ backgroundColor: 'var(--accent)' }}>
              <svg viewBox="0 0 24 24" className="w-3.5 h-3.5" fill="none" aria-hidden="true">
                <rect x="3" y="3" width="7.5" height="7.5" rx="2" fill="currentColor" style={{ color: 'var(--accent-fg)' }} />
                <rect x="13.5" y="3" width="7.5" height="7.5" rx="2" fill="currentColor" fillOpacity="0.65" style={{ color: 'var(--accent-fg)' }} />
                <rect x="3" y="13.5" width="7.5" height="7.5" rx="2" fill="currentColor" fillOpacity="0.65" style={{ color: 'var(--accent-fg)' }} />
                <rect x="13.5" y="13.5" width="7.5" height="7.5" rx="2" fill="currentColor" fillOpacity="0.92" style={{ color: 'var(--accent-fg)' }} />
              </svg>
            </div>
            <span className="text-[15px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>懒人工具箱</span>
            {androidMode && (
              <button
                type="button"
                onClick={handleOpenQr}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium cursor-pointer shrink-0"
                style={{
                  backgroundColor: connectionStatus === 'online' ? 'var(--success-soft)' : 'var(--bg-subtle)',
                  color: connectionStatus === 'online' ? 'var(--success)' : 'var(--text-muted)',
                }}
              >
                <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: connectionStatus === 'online' ? 'var(--success)' : 'var(--text-muted)' }} />
                {connectionStatus === 'online' ? '已连电脑' : '离线可用'}
              </button>
            )}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button type="button" onClick={handleOpenQr} className="fluent-btn fluent-btn-ghost w-9 h-9"><QrCode size={18} /></button>
            <button type="button" onClick={cycleTheme} className="fluent-btn fluent-btn-ghost w-9 h-9"><ThemeIcon size={18} /></button>
            <button type="button" onClick={() => setSettingsOpen(true)} className="fluent-btn fluent-btn-ghost w-9 h-9"><Settings size={18} /></button>
          </div>
        </header>

        <main className="flex-1 overflow-y-auto px-4 sm:px-6 md:px-8 pt-5 pb-[88px] md:pb-10">
          <div className="max-w-5xl mx-auto">
            {activeModule === 'reminders' && (
              <RemindersView
                reminders={reminders}
                waterLogs={waterLogs}
                onCheckin={handleCheckin}
                onLogWater={handleLogWater}
                onCreate={handleCreateReminder}
                onUpdate={handleUpdateReminder}
                onDelete={handleDeleteReminder}
                onQuickSendClip={handleAddTextClip}
                onOpenClipboard={() => setActiveModule('clipboard')}
                onTestNotify={async () => {
                  if (connectionStatus === 'online') await api.testNotify();
                  else triggerDueAlert({ reminderId: 'test', slotKey: `${getTodayKey()}|test`, title: '懒人工具箱 · 离线提醒测试', message: '电脑关机时，手机端也照常这样提醒你。', type: 'med', firedAt: Date.now(), isTest: true });
                }}
              />
            )}

            {activeModule === 'clipboard' && (
              <ClipboardView
                clips={clips}
                pendingQueue={pendingQueue}
                autoExpireDays={settings.autoExpireDays}
                connectionStatus={connectionStatus}
                onOpenConnect={handleOpenQr}
                onAddText={handleAddTextClip}
                onUploadFiles={handleUploadFiles}
                onUpdateClip={async (id, payload) => {
                  dispatchClipUpdate(id, payload);
                }}
                onDeleteClip={async (id) => {
                  dispatchClipDelete([id]);
                }}
                onDeleteQueued={async (id) => {
                  await removeOfflineQueueItem(id);
                  await refreshPendingQueue();
                }}
                onClearAll={async () => {
                  const unpinnedIds = clips.filter((c) => !c.pinned).map((c) => c.id);
                  if (unpinnedIds.length === 0) return;
                  if (connectionStatus === 'offline' || hasPendingClipEdits()) {
                    dispatchClipDelete(unpinnedIds);
                    pushToast('已清空非置顶内容（联网后自动同步）', 'info');
                    return;
                  }
                  try {
                    await api.clearClips();
                    setClips((prev) => prev.filter((c) => c.pinned));
                    pushToast('已清空非置顶内容', 'info');
                  } catch {
                    dispatchClipDelete(unpinnedIds);
                    setConnectionStatus('offline');
                    pushToast('电脑离线，已暂存清空操作', 'info');
                  }
                }}
                onPreview={setPreviewClip}
                onSendClipToCompress={async (clip) => {
                  try {
                    const f = await fetchClipAsFile(clip);
                    setActiveModule('compress');
                    setCompressIncoming([f]);
                  } catch (err) { pushToast((err as Error).message, 'error'); }
                }}
                onSendClipToMedia={async (clip) => {
                  try {
                    const f = await fetchClipAsFile(clip);
                    setActiveModule('media');
                    setMediaIncoming([f]);
                  } catch (err) { pushToast((err as Error).message, 'error'); }
                }}
                onRefreshClips={() => { api.getClips().then((r) => applyRemoteClips(r.clips)).catch(() => {}); }}
                onToast={pushToast}
              />
            )}

            {activeModule === 'compress' && (
              <ImageCompressView
                incomingFiles={compressIncoming}
                isOffline={connectionStatus === 'offline'}
                onConsumedIncoming={() => setCompressIncoming([])}
                onSendToClipboard={async (file) => { await handleUploadFiles([file]); }}
                onToast={pushToast}
              />
            )}

            {activeModule === 'media' && (
              <MediaExtractView
                incomingFiles={mediaIncoming}
                isOffline={connectionStatus === 'offline'}
                onConsumedIncoming={() => setMediaIncoming([])}
                onSendToClipboard={async (file) => { await handleUploadFiles([file]); }}
                onClipCreated={() => { api.getClips().then((res) => setClips(res.clips)).catch(() => {}); }}
                onToast={pushToast}
              />
            )}

            {activeModule === 'software' && (
              <SoftwareHubView
                software={software}
                settings={settings}
                isOffline={connectionStatus === 'offline'}
                onToggleMirror={async (useMirror) => {
                  await handleSaveSettings({ useMirror });
                  pushToast(useMirror ? '已开启国内加速镜像' : '已切回 GitHub 直连', 'info');
                }}
                onRefreshAll={async () => {
                  if (connectionStatus === 'offline') { pushToast('电脑离线时展示上次缓存的版本', 'info'); return; }
                  const res = await api.refreshSoftware();
                  if (res.software) setSoftware(res.software);
                }}
                onAddSoftware={async (payload) => {
                  if (connectionStatus === 'offline') throw new Error('请连上电脑后再添加新仓库');
                  const { item } = await api.addSoftware(payload);
                  setSoftware((prev) => [...prev, item]);
                }}
                onDeleteSoftware={async (id) => {
                  if (connectionStatus === 'offline') { pushToast('请连上电脑后再移除', 'info'); return; }
                  await api.deleteSoftware(id);
                  setSoftware((prev) => prev.filter((s) => s.id !== id));
                  pushToast('已移除软件', 'info');
                }}
                onToast={pushToast}
              />
            )}
          </div>
        </main>
      </div>

      <MobileTabBar activeModule={activeModule} onSelect={setActiveModule} pendingCount={pendingCount} />

      <GlobalDropOverlay
        visible={dropOverlay}
        kind={dropKind}
        onDropFiles={handleGlobalDrop}
        onCancel={() => { dragCounterRef.current = 0; setDropOverlay(false); }}
      />
      <ReminderAlertBar alert={dueAlert} onComplete={handleAlertComplete} onSnooze={handleAlertSnooze} onDismiss={() => dismissAlert()} />
      <LanConnectModal
        open={qrOpen}
        network={network}
        apkInfo={apkInfo}
        connectionStatus={connectionStatus}
        pcOrigin={pcOrigin}
        onSelectIp={async (ip) => { setNetwork(await api.network(ip)); }}
        onRefresh={async () => { setNetwork(await api.network()); api.apkInfo().then(setApkInfo).catch(() => {}); }}
        onSavePcOrigin={handleSavePcOrigin}
        onClose={() => setQrOpen(false)}
      />
      <SettingsModal open={settingsOpen} settings={settings} theme={theme} onThemeChange={setTheme} onSaveSettings={handleSaveSettings} onToast={pushToast} onClose={() => setSettingsOpen(false)} />
      <FilePreviewModal clip={previewClip} onClose={() => setPreviewClip(null)} />
      <ToastHost toasts={toasts} />
    </div>
  );
}
