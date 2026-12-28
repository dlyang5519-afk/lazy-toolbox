import { useCallback, useEffect, useRef, useState } from 'react';
import {
  append,
  checkLocal,
  openJournal,
  persist,
  pruneNativeIds,
  publishNative,
  reconcile,
  type Gesture,
} from '../lib/reminderJournal';
import {
  editClips,
  editSettings,
  flushChanges,
  hasPendingChanges,
  loadChanges,
  projectClips,
  projectSettings,
  type Changes,
} from '../lib/pendingChanges';
import {
  enqueueOfflineText,
  flushOfflineQueue,
  listOfflineQueue,
  type OfflineQueuedClip,
} from '../lib/offlineClipQueue';
import { api } from '../api';
import { androidBridge } from '../lib/androidBridge';
import {
  getServerOrigin,
  isAndroidShell,
  setServerOrigin,
} from '../lib/offlineStore';
import type {
  ApkInfo,
  AppSettings,
  ClipItem,
  ConnectionStatus,
  DueReminderEvent,
  NetworkSnapshot,
  Reminder,
  SoftwareItem,
} from '../types';

interface UseToolboxSyncParams {
  remindersRef: React.MutableRefObject<Reminder[]>;
  waterLogsRef: React.MutableRefObject<Record<string, number>>;
  settingsRef: React.MutableRefObject<AppSettings>;
  setReminders: React.Dispatch<React.SetStateAction<Reminder[]>>;
  setWaterLogs: React.Dispatch<React.SetStateAction<Record<string, number>>>;
  setClips: React.Dispatch<React.SetStateAction<ClipItem[]>>;
  setSoftware: React.Dispatch<React.SetStateAction<SoftwareItem[]>>;
  setSettings: React.Dispatch<React.SetStateAction<AppSettings>>;
  setNetwork: React.Dispatch<React.SetStateAction<NetworkSnapshot | null>>;
  setApkInfo: React.Dispatch<React.SetStateAction<ApkInfo | null>>;
  setAlerts: React.Dispatch<React.SetStateAction<DueReminderEvent[]>>;
  triggerDueAlert: (payload: DueReminderEvent) => void;
  pushToast: (msg: string, tone?: 'info' | 'success' | 'error') => void;
  setPcOrigin: React.Dispatch<React.SetStateAction<string>>;
}

export function useToolboxSync({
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
}: UseToolboxSyncParams) {
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('checking');
  const [pendingQueue, setPendingQueue] = useState<OfflineQueuedClip[]>([]);
  const sseRef = useRef<EventSource | null>(null);
  const [initial] = useState(() => openJournal({ reminders: remindersRef.current, waterLogs: waterLogsRef.current }));
  const state = useRef(initial);
  const mounted = useRef(false);
  const refresh = useRef<(silent?: boolean, full?: boolean) => Promise<boolean>>(async () => false);
  const running = useRef<Promise<boolean> | null>(null);
  const queued = useRef(0);
  const changesRef = useRef<Changes>(loadChanges());
  const libraryRunning = useRef<Promise<void> | null>(null);
  const libraryQueued = useRef<{ pushClipboard: boolean } | null>(null);
  const discoveredOnceRef = useRef(false);

  const isNetworkError = (err: unknown) => {
    const status = (err as { status?: number })?.status;
    return !(typeof status === 'number' && status >= 400 && status < 500);
  };

  const applyRemoteClips = useCallback(
    (remote: ClipItem[]) => setClips(projectClips(remote, changesRef.current)),
    [setClips]
  );

  const applyRemoteSettings = useCallback(
    (remote: AppSettings) => setSettings(projectSettings(remote, changesRef.current)),
    [setSettings]
  );

  const refreshPendingQueue = useCallback(async () => {
    const items = await listOfflineQueue();
    setPendingQueue(items);
  }, []);

  const closeSse = useCallback(() => {
    if (sseRef.current) {
      sseRef.current.close();
      sseRef.current = null;
    }
  }, []);

  const drainRef = useRef<(allowRetry?: boolean) => Promise<boolean>>(async () => false);

  const publish = useCallback((next: typeof initial, native = true, allowRetry = true) => {
    state.current = next;
    setReminders(next.reminders);
    setWaterLogs(next.waterLogs);
    try { persist(next); }
    catch {
      pushToast('本地空间不足，尚未持久保存，请勿关闭页面', 'error');
      return;
    }
    if (native) {
      publishNative(next)
        .then((installed) => {
          if (installed) {
            const pruned = pruneNativeIds(state.current);
            if (pruned !== state.current) {
              state.current = pruned;
              try { persist(pruned); } catch { /* ignore */ }
            }
          } else if (allowRetry && mounted.current) {
            void drainRef.current(false);
          }
        })
        .catch(() => pushToast('系统闹钟同步失败', 'error'));
    }
  }, [pushToast, setReminders, setWaterLogs]);

  const drain = useCallback(async (allowRetry = true) => {
    if (!androidBridge.isAvailable()) return false;
    const { actions, snapshot } = await androidBridge.consumePendingReminderActions();
    const before = state.current;
    let next = before;
    if (snapshot && Number.isFinite(snapshot.revision) && snapshot.revision > (next.revision ?? -1)) {
      next = reconcile(
        next,
        {
          reminders: snapshot.reminders as Reminder[],
          waterLogs: snapshot.waterLogs,
          revision: snapshot.revision,
        },
        Array.isArray(snapshot.acknowledged) ? snapshot.acknowledged : []
      );
    }
    for (const action of actions) next = append(next, action, action);
    if (before !== next) publish(next, true, allowRetry);
    return before !== next;
  }, [publish]);
  drainRef.current = drain;

  const openSse = useCallback(() => {
    const origin = getServerOrigin();
    const current = sseRef.current;
    if (current && current.readyState !== EventSource.CLOSED &&
      current.url === new URL(origin + '/api/events', location.href).href) return;
    closeSse();
    const es = new EventSource(`${origin}/api/events`);
    sseRef.current = es;

    es.addEventListener('reminders:changed', () => { void refresh.current(true, false); });

    es.addEventListener('clips:changed', () => {
      api
        .getClips()
        .then((res) => applyRemoteClips(res.clips))
        .catch(() => {});
    });

    es.addEventListener('settings:changed', (e) => {
      try {
        const data = JSON.parse((e as MessageEvent).data);
        if (data?.settings) applyRemoteSettings(data.settings);
      } catch {
        // ignore
      }
    });

    es.addEventListener('software:updated', (e) => {
      try {
        const data = JSON.parse((e as MessageEvent).data);
        if (Array.isArray(data?.software)) setSoftware(data.software);
      } catch {
        // ignore
      }
    });

    es.addEventListener('reminder:due', (e) => {
      try {
        const payload = JSON.parse((e as MessageEvent).data) as DueReminderEvent;
        if (window.lazyDesktop?.hasInteractivePopup && settingsRef.current.pcNativeToast) {
          return;
        }
        triggerDueAlert(payload);
      } catch {
        // ignore
      }
    });

    es.addEventListener('reminder:resolved', (e) => {
      try {
        const data = JSON.parse((e as MessageEvent).data) as {
          reminderId?: string;
          slotKey?: string;
          type?: string;
        };
        setAlerts(items => items.filter(item => {
          if (item.isTest) return true;
          if (data.type === 'water' && item.type === 'water') return false;
          return data.reminderId !== item.reminderId || !!(data.slotKey && data.slotKey !== item.slotKey);
        }));
      } catch {
        // ignore
      }
    });

    es.onerror = () => { if (sseRef.current === es) setConnectionStatus('offline'); };
    let reconnect = false;
    es.onopen = () => {
      if (es !== sseRef.current) return;
      setConnectionStatus('online');
      if (reconnect) void refresh.current();
      else void refresh.current(true, false); // cover the gap between bootstrap and subscribe
      reconnect = true;
    };
  }, [
    applyRemoteClips,
    applyRemoteSettings,
    closeSse,
    setAlerts,
    setSoftware,
    settingsRef,
    triggerDueAlert,
  ]);

  const flushLibrary = useCallback(
    (pushClipboard = false): Promise<void> => {
      libraryQueued.current = {
        pushClipboard: Boolean(libraryQueued.current?.pushClipboard || pushClipboard),
      };
      if (libraryRunning.current) return libraryRunning.current;
      const run = async () => {
        while (mounted.current && libraryQueued.current) {
          const { pushClipboard: shouldPush } = libraryQueued.current;
          libraryQueued.current = null;
          const origin = getServerOrigin();
          const stale = () => origin !== getServerOrigin() || !mounted.current;
          try {
            // 1. Flush offline settings first, then clip edits/deletes.
            const changeRes = await flushChanges(
              changesRef.current,
              {
                updateSettings: api.updateSettings,
                updateClip: api.updateClip,
                deleteClip: api.deleteClip,
              },
              stale
            );
            if (stale()) continue;
            if (changeRes.latestSettings) {
              applyRemoteSettings(changeRes.latestSettings);
            }

            // 2. Push Android clipboard only if freshly-flushed settings allow it.
            if (shouldPush && androidBridge.isAvailable()) {
              const effectiveAutoSync =
                projectSettings(settingsRef.current, changesRef.current).autoSyncClipboard !== false;
              if (effectiveAutoSync) {
                androidBridge.pushCurrentClipboard(true).catch(() => {});
              }
            }

            // 3. Drain Android native pending shares with opId and finally-ack.
            let shareSent = 0;
            let shareFailed = false;
            if (androidBridge.isAvailable() && !stale()) {
              const nativePending = await androidBridge.consumePendingShares([]).catch(() => []);
              const ackIds: string[] = [];
              try {
                for (const item of nativePending) {
                  if (stale()) break;
                  if (!item?.text) {
                    if (item?.opId) ackIds.push(item.opId);
                    continue;
                  }
                  try {
                    await api.addTextClip(item.text, false, {
                      source: 'android-share',
                      openOnPc: Boolean(item.openOnPc),
                      opId: item.opId,
                    });
                    if (item.opId) ackIds.push(item.opId);
                    shareSent += 1;
                  } catch (err) {
                    if (isNetworkError(err)) {
                      shareFailed = true;
                      try {
                        await enqueueOfflineText(item.text, Boolean(item.openOnPc), item.opId);
                        if (item.opId) ackIds.push(item.opId);
                      } catch {
                        // keep in native prefs for retry
                      }
                      break;
                    }
                    if (item.opId) ackIds.push(item.opId);
                  }
                }
              } finally {
                if (ackIds.length > 0) {
                  await androidBridge.consumePendingShares(ackIds).catch(() => {});
                }
              }
            }

            // 4. Flush IndexedDB offline clip queue oldest-first with opId.
            const queueRes =
              !stale() && !shareFailed
                ? await flushOfflineQueue(
                    {
                      sendText: async (id, text, openOnPc) => {
                        await api.addTextClip(text, false, {
                          source: 'android-offline',
                          openOnPc,
                          opId: id,
                        });
                      },
                      sendFile: async (id, blob, fileName) => {
                        await api.uploadClipFile(blob, fileName, '', id);
                      },
                    },
                    stale
                  )
                : { flushed: 0, failed: shareFailed };

            // 5. Refresh queue & clips + surface offline fallback.
            await refreshPendingQueue();
            if (!stale() && (changeRes.clipsUpdated || shareSent > 0 || queueRes.flushed > 0)) {
              api
                .getClips()
                .then((res) => {
                  if (!stale()) applyRemoteClips(res.clips);
                })
                .catch(() => {});
            }
            const totalFlushed = shareSent + queueRes.flushed;
            if (totalFlushed > 0) {
              pushToast(`已自动补传 ${totalFlushed} 条离线暂存内容`, 'success');
            }
            if (!stale() && (shareFailed || queueRes.failed)) {
              setConnectionStatus('offline');
            }
          } catch (err) {
            if (!stale() && isNetworkError(err)) {
              setConnectionStatus('offline');
            }
          }
        }
      };
      libraryRunning.current = run().finally(() => {
        libraryRunning.current = null;
      });
      return libraryRunning.current;
    },
    [applyRemoteClips, applyRemoteSettings, pushToast, refreshPendingQueue, settingsRef]
  );

  // Serialize pull, push and replay. A new gesture during an HTTP request
  // schedules another pass, without acknowledging the unsent suffix.
  const syncWithServer = useCallback((silent = true, full = true): Promise<boolean> => {
    queued.current = Math.max(queued.current, full ? 2 : 1);
    if (running.current) return running.current;
    const run = async () => {
      while (mounted.current && queued.current) {
        const bootstrap = queued.current === 2;
        queued.current = 0;
        const origin = getServerOrigin();
        try {
          await drain();
          const data = bootstrap ? await api.bootstrap() : null;
          if (origin !== getServerOrigin() || !mounted.current) continue;
          const { pending, legacy } = state.current;
          const actions = pending.slice(0, 500);
          const sending = actions.length > 0 || !!legacy;
          const remote = sending ? await api.syncOffline({ actions, legacy }) : data || await api.getReminders();
          if (origin !== getServerOrigin() || !mounted.current) continue;
          const ack = 'acknowledged' in remote && Array.isArray(remote.acknowledged) ? remote.acknowledged : [];
          if (sending && (remote.revision === undefined || !actions.every(a => ack.includes(a.opId)))) {
            throw Error('电脑端尚未支持操作确认');
          }
          const drained = await drain();
          const local = state.current;
          if (sending || drained || local.pending.length || remote.revision !== local.revision || local.revision === undefined) {
            publish(reconcile(local, remote, ack));
          }
          if (
            state.current.pending.length > 0 ||
            (remote.revision !== undefined && (state.current.revision ?? -1) > remote.revision)
          ) {
            queued.current = Math.max(1, queued.current);
          }
          if (data) {
            discoveredOnceRef.current = false;
            applyRemoteClips(data.clips);
            setSoftware(data.software);
            applyRemoteSettings(data.settings);
            setNetwork(data.network);
            if (androidBridge.isAvailable()) {
              androidBridge.configureSync({ pcOrigin: origin }).catch(() => {});
            }
            api.apkInfo().then(setApkInfo).catch(() => {});
            openSse();
            void flushLibrary(true);
          } else if (hasPendingChanges(changesRef.current)) {
            void flushLibrary(false);
          }
          setConnectionStatus('online');
        } catch {
          if (origin !== getServerOrigin()) continue;
          if (bootstrap && isAndroidShell() && androidBridge.isAvailable() && !discoveredOnceRef.current) {
            discoveredOnceRef.current = true;
            const found = await androidBridge.discoverPc(3200).catch(() => ({ found: false as const }));
            if (found.found && found.url && found.url !== origin && getServerOrigin() === origin) {
              setPcOrigin(setServerOrigin(found.url));
              queued.current = 2;
              continue;
            }
          }
          setConnectionStatus('offline');
          if (!silent) pushToast('暂时连不上电脑，已保持离线可用模式', 'info');
          return false;
        }
      }
      if (!silent) pushToast('已连接电脑并完成同步', 'success');
      return true;
    };
    running.current = run().finally(() => { running.current = null; });
    return running.current;
  }, [applyRemoteClips, applyRemoteSettings, drain, flushLibrary, openSse, publish, pushToast, setApkInfo, setNetwork, setPcOrigin, setSoftware]);
  refresh.current = syncWithServer;

  const dispatchReminder = useCallback((gesture: Gesture) => {
    publish(append(state.current, gesture));
    if (connectionStatus !== 'offline') void syncWithServer(true, false);
  }, [connectionStatus, publish, syncWithServer]);

  const dispatchClipUpdate = useCallback((id: string, patch: { pinned?: boolean; text?: string }) => {
    editClips(changesRef.current, [id], patch);
    setClips((prev) => projectClips(prev, changesRef.current));
    if (connectionStatus !== 'offline') void flushLibrary(false);
  }, [connectionStatus, flushLibrary, setClips]);

  const dispatchClipDelete = useCallback((ids: string[]) => {
    editClips(changesRef.current, ids, null);
    setClips((prev) => projectClips(prev, changesRef.current));
    if (connectionStatus !== 'offline') void flushLibrary(false);
  }, [connectionStatus, flushLibrary, setClips]);

  const dispatchSettings = useCallback((patch: Partial<AppSettings>) => {
    editSettings(changesRef.current, patch);
    setSettings((prev) => projectSettings(prev, changesRef.current));
    if (connectionStatus !== 'offline') void flushLibrary(false);
  }, [connectionStatus, flushLibrary, setSettings]);

  const hasPendingClipEdits = useCallback(() => Object.keys(changesRef.current.clips).length > 0, []);

  useEffect(() => {
    mounted.current = true;
    publish(state.current, false);
    refreshPendingQueue();
    void syncWithServer();
    const onFocus = () => {
      if (sseRef.current?.readyState !== EventSource.OPEN) {
        void syncWithServer();
        return;
      }
      if (androidBridge.isAvailable()) {
        drain()
          .then((changed) => {
            if (changed || state.current.pending.length) void syncWithServer(true, false);
          })
          .catch(() => setConnectionStatus('offline'));
        void flushLibrary(true);
      } else if (hasPendingChanges(changesRef.current)) {
        void flushLibrary(false);
      } else {
        listOfflineQueue()
          .then((items) => {
            if (items.length > 0) void flushLibrary(false);
          })
          .catch(() => {});
      }
    };
    const onVisible = () => { if (document.visibilityState === 'visible') onFocus(); };
    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onFocus);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      mounted.current = false;
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', onFocus);
      document.removeEventListener('visibilitychange', onVisible);
      closeSse();
    };
  }, [syncWithServer, closeSse, refreshPendingQueue, drain, flushLibrary, publish]);

  useEffect(() => {
    if (connectionStatus !== 'offline') return;
    const tick = () => {
      if (androidBridge.isAvailable()) return; // native alarms own background delivery
      const { next, events } = checkLocal(state.current);
      if (next !== state.current) publish(next);
      events.forEach(triggerDueAlert);
    };
    tick();
    const retryTimer = window.setInterval(() => {
      tick();
      void syncWithServer();
    }, 15_000);
    return () => window.clearInterval(retryTimer);
  }, [connectionStatus, syncWithServer, publish, triggerDueAlert]);

  return {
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
  };
}
