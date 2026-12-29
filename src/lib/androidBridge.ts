export interface NativeSyncStatus {
  pcOrigin: string;
  bgSyncEnabled: boolean;
  autoSaveImagesToGallery: boolean;
  autoSyncScreenshots?: boolean;
  serviceRunning: boolean;
  notificationsAllowed: boolean;
  exactAlarmAllowed?: boolean;
  storageAllowed?: boolean;
  installed?: boolean;
}

export interface NativeReminderSnapshot {
  reminders: unknown[];
  waterLogs: Record<string, number>;
  revision: number;
  acknowledged: string[];
}

export interface NativeReminderAction {
  opId: string;
  kind: 'checkin' | 'water' | 'snooze';
  reminderId?: string;
  slotKey?: string;
  dateKey?: string;
  delta?: number;
  minutes?: number;
  ts: number;
}

export interface PhoneRecentFile {
  uri: string;
  name: string;
  mimeType: string;
  size: number;
  modifiedAt: number;
  bucket: string;
  kind: 'image' | 'video' | 'doc' | 'apk' | 'file';
}

export interface PendingShareItem {
  opId: string;
  text: string;
  openOnPc?: boolean;
  createdAt?: number;
}

interface LazyNativePluginApi {
  configureSync: (opts: {
    pcOrigin?: string;
    bgSyncEnabled?: boolean;
    autoSaveImagesToGallery?: boolean;
    autoSyncScreenshots?: boolean;
  }) => Promise<NativeSyncStatus>;
  getSyncStatus: () => Promise<NativeSyncStatus>;
  requestNotificationPermission: () => Promise<NativeSyncStatus>;
  saveImageToGallery: (opts: {
    url: string;
    fileName?: string;
    mimeType?: string;
  }) => Promise<{ ok: boolean; uri?: string }>;
  openFileWithSystem: (opts: {
    url: string;
    fileName?: string;
    mimeType?: string;
  }) => Promise<{ ok: boolean }>;
  shareFileToApps: (opts: {
    url: string;
    fileName?: string;
    mimeType?: string;
  }) => Promise<{ ok: boolean }>;
  pushCurrentClipboard: (opts?: {
    onlyIfChanged?: boolean;
  }) => Promise<{ ok: boolean; kind?: string; skipped?: boolean; empty?: boolean; error?: string }>;
  discoverPc: (opts?: { timeoutMs?: number }) => Promise<{ found: boolean; url?: string }>;
  consumePendingShares: (opts: { acknowledged: string[] }) => Promise<{ items: PendingShareItem[] }>;
  syncReminders: (opts: { reminders: unknown[]; waterLogs: Record<string, number>; nativeIds: string[]; pending: unknown[]; revision: number }) => Promise<NativeSyncStatus>;
  consumePendingReminderActions: () => Promise<{
    actions: NativeReminderAction[];
    snapshot?: NativeReminderSnapshot | null;
  }>;
  testNativeReminder: (opts?: { type?: 'med' | 'water' }) => Promise<{ ok: boolean }>;
  openExactAlarmSettings: () => Promise<NativeSyncStatus>;
  requestStoragePermission: () => Promise<{ hasPermission: boolean }>;
  listRecentPhoneFiles: (opts?: { limit?: number; kind?: string }) => Promise<{
    hasPermission: boolean;
    files: PhoneRecentFile[];
  }>;
  sendPhoneFileToPc: (opts: { uri: string; name: string; mimeType: string }) => Promise<{ ok: boolean }>;
  openPhoneFile: (opts: { uri: string; mimeType: string }) => Promise<{ ok: boolean }>;
  sharePhoneFile: (opts: { uri: string; mimeType: string }) => Promise<{ ok: boolean }>;
}

function getPlugin(): LazyNativePluginApi | null {
  if (typeof window === 'undefined') return null;
  const cap = (window as unknown as {
    Capacitor?: { Plugins?: { LazyNative?: LazyNativePluginApi }; isNativePlatform?: () => boolean };
  }).Capacitor;
  if (!cap?.Plugins?.LazyNative) return null;
  return cap.Plugins.LazyNative;
}

export const androidBridge = {
  isAvailable: () => Boolean(getPlugin()),
  configureSync: async (opts: {
    pcOrigin?: string;
    bgSyncEnabled?: boolean;
    autoSaveImagesToGallery?: boolean;
    autoSyncScreenshots?: boolean;
  }) => {
    const p = getPlugin();
    if (!p) return null;
    return p.configureSync(opts);
  },
  getSyncStatus: async () => {
    const p = getPlugin();
    if (!p) return null;
    return p.getSyncStatus();
  },
  requestNotificationPermission: async () => {
    const p = getPlugin();
    if (!p) return null;
    return p.requestNotificationPermission();
  },
  saveImageToGallery: async (url: string, fileName?: string, mimeType?: string) => {
    const p = getPlugin();
    if (!p) throw new Error('当前环境不支持直接写入相册');
    return p.saveImageToGallery({ url, fileName, mimeType });
  },
  openFileWithSystem: async (url: string, fileName?: string, mimeType?: string) => {
    const p = getPlugin();
    if (!p) throw new Error('当前环境不支持直接呼起系统打开');
    return p.openFileWithSystem({ url, fileName, mimeType });
  },
  shareFileToApps: async (url: string, fileName?: string, mimeType?: string) => {
    const p = getPlugin();
    if (!p) throw new Error('当前环境不支持原生转发');
    return p.shareFileToApps({ url, fileName, mimeType });
  },
  pushCurrentClipboard: async (onlyIfChanged = false) => {
    const p = getPlugin();
    if (!p) return { ok: false, skipped: true };
    return p.pushCurrentClipboard({ onlyIfChanged });
  },
  discoverPc: async (timeoutMs = 4000) => {
    const p = getPlugin();
    if (!p) return { found: false };
    return p.discoverPc({ timeoutMs });
  },
  consumePendingShares: async (acknowledged: string[] = []) => {
    const p = getPlugin();
    if (!p) return [];
    const res = await p.consumePendingShares({ acknowledged });
    return Array.isArray(res?.items) ? res.items : [];
  },
  syncReminders: async (reminders: unknown[], waterLogs: Record<string, number>, nativeIds: string[], pending: unknown[], revision: number) => {
    const p = getPlugin();
    if (!p) return null;
    return p.syncReminders({ reminders, waterLogs, nativeIds, pending, revision });
  },
  consumePendingReminderActions: async () => {
    const p = getPlugin();
    if (!p) return { actions: [], snapshot: null };
    const res = await p.consumePendingReminderActions();
    return {
      actions: Array.isArray(res?.actions) ? res.actions : [],
      snapshot: res?.snapshot || null,
    };
  },
  testNativeReminder: async (type: 'med' | 'water' = 'med') => {
    const p = getPlugin();
    if (!p) return { ok: false };
    return p.testNativeReminder({ type });
  },
  openExactAlarmSettings: async () => {
    const p = getPlugin();
    if (!p) return null;
    return p.openExactAlarmSettings();
  },
  requestStoragePermission: async () => {
    const p = getPlugin();
    if (!p) return { hasPermission: false };
    return p.requestStoragePermission();
  },
  listRecentPhoneFiles: async (limit = 45, kind = 'all') => {
    const p = getPlugin();
    if (!p) return { hasPermission: false, files: [] };
    return p.listRecentPhoneFiles({ limit, kind });
  },
  sendPhoneFileToPc: async (file: { uri: string; name: string; mimeType: string }) => {
    const p = getPlugin();
    if (!p) throw new Error('仅安卓 APP 支持直接读取手机文件');
    return p.sendPhoneFileToPc(file);
  },
  openPhoneFile: async (uri: string, mimeType: string) => {
    const p = getPlugin();
    if (!p) throw new Error('仅安卓 APP 支持');
    return p.openPhoneFile({ uri, mimeType });
  },
  sharePhoneFile: async (uri: string, mimeType: string) => {
    const p = getPlugin();
    if (!p) throw new Error('仅安卓 APP 支持');
    return p.sharePhoneFile({ uri, mimeType });
  },
};

export function canWebShareFiles(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.share === 'function' && typeof navigator.canShare === 'function';
}

export async function shareFileViaWebApi(url: string, fileName: string, mimeType: string): Promise<boolean> {
  if (!canWebShareFiles()) return false;
  try {
    const resp = await fetch(url);
    const blob = await resp.blob();
    const file = new File([blob], fileName, { type: mimeType || blob.type });
    if (!navigator.canShare({ files: [file] })) return false;
    await navigator.share({ files: [file], title: fileName });
    return true;
  } catch {
    return false;
  }
}
