import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { androidBridge } from '../lib/androidBridge';
import {
  flushOfflineQueue,
  listOfflineQueue,
  type OfflineQueuedClip,
} from '../lib/offlineClipQueue';
import {
  getServerOrigin,
  isAndroidShell,
  isOfflineDirty,
  setOfflineDirty,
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
  setDueAlert: React.Dispatch<React.SetStateAction<DueReminderEvent | null>>;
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
  setDueAlert,
  triggerDueAlert,
  pushToast,
  setPcOrigin,
}: UseToolboxSyncParams) {
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('checking');
  const [pendingQueue, setPendingQueue] = useState<OfflineQueuedClip[]>([]);
  const sseRef = useRef<EventSource | null>(null);
  const discoveredOnceRef = useRef(false);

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

  const openSse = useCallback(() => {
    closeSse();
    const origin = getServerOrigin();
    const es = new EventSource(`${origin}/api/events`);
    sseRef.current = es;

    es.addEventListener('reminders:changed', () => {
      api
        .getReminders()
        .then((res) => {
          setReminders(res.reminders);
          setWaterLogs(res.waterLogs);
        })
        .catch(() => {});
    });

    es.addEventListener('clips:changed', () => {
      api
        .getClips()
        .then((res) => setClips(res.clips))
        .catch(() => {});
    });

    es.addEventListener('settings:changed', (e) => {
      try {
        const data = JSON.parse((e as MessageEvent).data);
        if (data?.settings) setSettings(data.settings);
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
          type?: string;
        };
        setDueAlert((prev) => {
          if (!prev) return null;
          if (data.type === 'water' && prev.type === 'water') return null;
          if (data.reminderId && prev.reminderId === data.reminderId) return null;
          return prev;
        });
      } catch {
        // ignore
      }
    });

    es.onerror = () => setConnectionStatus('offline');
  }, [
    closeSse,
    setClips,
    setDueAlert,
    setReminders,
    setSettings,
    setSoftware,
    setWaterLogs,
    settingsRef,
    triggerDueAlert,
  ]);

  const flushAllOffline = useCallback(async () => {
    // 1. Drain native Android shares captured while PC was offline
    if (androidBridge.isAvailable()) {
      const nativePending = await androidBridge.consumePendingShares().catch(() => []);
      for (const item of nativePending) {
        if (!item?.text) continue;
        try {
          await api.addTextClip(item.text, false, {
            source: 'android-share',
            openOnPc: Boolean(item.openOnPc),
          });
        } catch {
          // ignore
        }
      }
    }

    // 2. Flush IndexedDB queued clips
    const count = await flushOfflineQueue({
      sendText: async (text, openOnPc) => {
        await api.addTextClip(text, false, { source: 'android-offline', openOnPc });
      },
      sendFile: async (blob, fileName) => {
        await api.uploadClipFile(blob, fileName);
      },
    });
    if (count > 0) {
      await refreshPendingQueue();
      api
        .getClips()
        .then((res) => setClips(res.clips))
        .catch(() => {});
      pushToast(`已自动补传 ${count} 条离线暂存内容`, 'success');
    }
  }, [pushToast, refreshPendingQueue, setClips]);

  const syncWithServer = useCallback(
    async (silent = true): Promise<boolean> => {
      try {
        const data = await api.bootstrap();
        discoveredOnceRef.current = false;

        if (isOfflineDirty()) {
          try {
            const merged = await api.syncOffline({
              reminders: remindersRef.current,
              waterLogs: waterLogsRef.current,
            });
            setReminders(merged.reminders);
            setWaterLogs(merged.waterLogs);
            setOfflineDirty(false);
          } catch {
            setReminders(data.reminders);
            setWaterLogs(data.waterLogs);
          }
        } else {
          setReminders(data.reminders);
          setWaterLogs(data.waterLogs);
        }

        setClips(data.clips);
        setSoftware(data.software);
        setSettings(data.settings);
        setNetwork(data.network);
        setConnectionStatus('online');

        if (androidBridge.isAvailable()) {
          androidBridge.configureSync({ pcOrigin: getServerOrigin() }).catch(() => {});
          if (data.settings.autoSyncClipboard !== false) {
            androidBridge.pushCurrentClipboard(true).catch(() => {});
          }
        }

        api.apkInfo().then(setApkInfo).catch(() => {});
        openSse();
        flushAllOffline().catch(() => {});
        if (!silent) pushToast('已连接电脑并完成同步', 'success');
        return true;
      } catch {
        // On Android, auto-discover PC once via mDNS when router changed IP
        if (isAndroidShell() && androidBridge.isAvailable() && !discoveredOnceRef.current) {
          discoveredOnceRef.current = true;
          const found = await androidBridge.discoverPc(3200).catch(() => ({ found: false as const }));
          if (found.found && found.url && found.url !== getServerOrigin()) {
            const clean = setServerOrigin(found.url);
            setPcOrigin(clean);
            androidBridge.configureSync({ pcOrigin: clean }).catch(() => {});
            return syncWithServer(silent);
          }
        }
        closeSse();
        setConnectionStatus('offline');
        if (!silent) pushToast('暂时连不上电脑，已保持离线可用模式', 'info');
        return false;
      }
    },
    [
      closeSse,
      flushAllOffline,
      openSse,
      pushToast,
      remindersRef,
      setApkInfo,
      setClips,
      setNetwork,
      setPcOrigin,
      setReminders,
      setSettings,
      setSoftware,
      setWaterLogs,
      waterLogsRef,
    ]
  );

  useEffect(() => {
    refreshPendingQueue();
    syncWithServer(true);
    const onFocus = () => {
      syncWithServer(true);
    };
    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', onFocus);
      closeSse();
    };
  }, [syncWithServer, closeSse, refreshPendingQueue]);

  useEffect(() => {
    if (connectionStatus !== 'offline') return;
    const retryTimer = window.setInterval(() => {
      syncWithServer(true);
    }, 15_000);
    return () => window.clearInterval(retryTimer);
  }, [connectionStatus, syncWithServer]);

  return {
    connectionStatus,
    setConnectionStatus,
    pendingQueue,
    refreshPendingQueue,
    syncWithServer,
  };
}
