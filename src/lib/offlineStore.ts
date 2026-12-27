import type {
  AppSettings,
  ClipItem,
  Reminder,
  SoftwareItem,
} from '../types';

const STATE_KEY = 'lazybox.offline.state.v1';
const ORIGIN_KEY = 'lazybox.serverOrigin.v1';
const DIRTY_KEY = 'lazybox.offline.dirty.v1';

export interface OfflineSnapshot {
  reminders: Reminder[];
  waterLogs: Record<string, number>;
  clips: ClipItem[];
  software: SoftwareItem[];
  settings: AppSettings;
  savedAt: number;
}

export const DEFAULT_SETTINGS: AppSettings = {
  autoExpireDays: 7,
  pcNativeToast: true,
  autoSyncClipboard: true,
  launcherHotkey: 'Alt+Q',
  clipboardHotkey: 'Alt+V',
  pasteFileHotkey: 'Alt+S',
  pinImageHotkey: 'Alt+P',
  topmostHotkey: 'Alt+T',
  dock: {
    enabled: true,
    edge: 'right',
    yRatio: 0.42,
    triggerMode: 'hover',
    hideInFullscreen: true,
    widgets: {
      clipboard: true,
      dropZone: true,
      shelf: true,
      windowControl: true,
      quickActions: true,
      quickCheckin: true,
      keepAwake: false,
    },
  },
  pushUrl: '',
  pushType: 'auto',
  githubMirror: 'https://gh-proxy.com/',
  useMirror: true,
};

export function getDefaultOfflineSnapshot(): OfflineSnapshot {
  const now = Date.now();
  return {
    reminders: [
      {
        id: 'rem_med_daily',
        type: 'med',
        title: '日常吃药',
        note: '饭后温水服用，点一下防重吃',
        enabled: true,
        times: ['09:00', '21:00'],
        checkins: {},
        firedKeys: {},
        snoozedUntil: null,
        createdAt: now,
      },
      {
        id: 'rem_water',
        type: 'water',
        title: '喝水提醒',
        note: '隔一段时间顺手喝两口',
        enabled: true,
        intervalMinutes: 90,
        startTime: '09:30',
        endTime: '22:00',
        dailyGoal: 8,
        lastFiredAt: null,
        snoozedUntil: null,
        createdAt: now,
      },
      {
        id: 'rem_bill_sample',
        type: 'bill',
        title: '会员自动续费检查',
        note: '示例提醒：改成你要盯的会员或账单日',
        enabled: false,
        cycle: 'monthly',
        dayOfMonth: 28,
        targetDate: '',
        remindDaysBefore: 2,
        time: '10:00',
        checkins: {},
        firedKeys: {},
        snoozedUntil: null,
        createdAt: now,
      },
    ],
    waterLogs: {},
    clips: [],
    software: [
      {
        id: 'sw_arke',
        name: 'Arke',
        type: 'github',
        repo: 'Koimsurai/Arke',
        tag: '文件管理',
        desc: 'Rust + GPU 极速文件管理器，自带类 Everything 全盘秒搜与空格预览',
        builtin: true,
        release: null,
      },
      {
        id: 'sw_pasteex',
        name: 'PasteEx',
        type: 'github',
        repo: 'huiyadanli/PasteEx',
        tag: '剪贴板',
        desc: '在 Windows 桌面或任意文件夹内直接将剪贴板图片粘贴为文件',
        builtin: true,
        release: null,
      },
      {
        id: 'sw_powertoys',
        name: 'PowerToys',
        type: 'github',
        repo: 'microsoft/PowerToys',
        tag: '系统增强',
        desc: '微软官方开源套件：解除文件占用、分屏、窗口裁剪置顶、高级粘贴',
        builtin: true,
        release: null,
      },
      {
        id: 'sw_wiztree',
        name: 'WizTree',
        type: 'direct',
        directUrl: 'https://diskanalyzer.com/download',
        wingetId: 'AntibodySoftware.WizTree',
        tag: '磁盘清理',
        desc: '3 秒扫描全盘空间，一眼揪出是谁偷偷吃光了 C 盘',
        builtin: true,
        release: null,
      },
      {
        id: 'sw_twinkle_tray',
        name: 'Twinkle Tray',
        type: 'github',
        repo: 'xanderfrangos/twinkle-tray',
        tag: '显示器',
        desc: '任务栏直接调节外接显示器物理亮度，告别盲摸背面按键',
        builtin: true,
        release: null,
      },
      {
        id: 'sw_eartrumpet',
        name: 'EarTrumpet',
        type: 'github',
        repo: 'File-New-Project/EarTrumpet',
        fallbackUrl: 'https://apps.microsoft.com/detail/9nblggh516xp',
        wingetId: 'File-New-Project.EarTrumpet',
        tag: '音量控制',
        desc: '托盘一键独立调节每个软件的音量，快速切换耳机与音箱',
        builtin: true,
        release: null,
      },
      {
        id: 'sw_localsend',
        name: 'LocalSend',
        type: 'github',
        repo: 'localsend/localsend',
        tag: '局域网传文件',
        desc: '手机与电脑局域网满速互传原图和大文件，支持 Windows 与安卓 APK',
        builtin: true,
        release: null,
      },
      {
        id: 'sw_droppoint',
        name: 'DropPoint',
        type: 'github',
        repo: 'GameGodS3/DropPoint',
        tag: '暂存架',
        desc: '跨文件夹拖拽文件时的轻量悬浮暂存架，拖进去统一搬走',
        builtin: true,
        release: null,
      },
      {
        id: 'sw_onlyoffice',
        name: 'ONLYOFFICE',
        type: 'github',
        repo: 'ONLYOFFICE/DesktopEditors',
        wingetId: 'ONLYOFFICE.DesktopEditors',
        tag: 'Word / PDF',
        desc: '开源替代微软 Office / WPS，免费编辑 Word、Excel、PPT 和 PDF，无广告无会员',
        builtin: true,
        release: null,
      },
      {
        id: 'sw_stirling_pdf',
        name: 'Stirling-PDF',
        type: 'github',
        repo: 'Stirling-Tools/Stirling-PDF',
        tag: 'PDF 工具箱',
        desc: '开源本地 PDF 全能箱：合并、拆分、压缩、转 Word、去水印全免费',
        builtin: true,
        release: null,
      },
    ],
    settings: { ...DEFAULT_SETTINGS },
    savedAt: now,
  };
}

export function isAndroidShell(): boolean {
  if (import.meta.env.VITE_ANDROID_SHELL === '1') return true;
  if (typeof window === 'undefined') return false;
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  if (cap?.isNativePlatform?.()) return true;
  return (
    window.location.protocol === 'https:' &&
    window.location.hostname === 'localhost' &&
    !window.location.port
  );
}

export function normalizeOrigin(raw: string): string {
  const trimmed = String(raw || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `http://${trimmed}`;
}

export function getServerOrigin(): string {
  if (!isAndroidShell()) return '';
  try {
    const saved = localStorage.getItem(ORIGIN_KEY);
    if (saved) return normalizeOrigin(saved);
  } catch {
    // ignore
  }
  const envDefault = String(import.meta.env.VITE_DEFAULT_PC_URL || '').trim();
  return normalizeOrigin(envDefault);
}

export function setServerOrigin(url: string): string {
  const clean = normalizeOrigin(url);
  try {
    if (clean) localStorage.setItem(ORIGIN_KEY, clean);
    else localStorage.removeItem(ORIGIN_KEY);
  } catch {
    // ignore
  }
  return clean;
}

export function resolveServerUrl(relPath: string): string {
  if (!relPath) return '';
  if (/^https?:\/\//i.test(relPath)) return relPath;
  const origin = getServerOrigin();
  return `${origin}${relPath.startsWith('/') ? relPath : `/${relPath}`}`;
}

export function loadOfflineSnapshot(): OfflineSnapshot {
  try {
    const raw = localStorage.getItem(STATE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<OfflineSnapshot>;
      const fallback = getDefaultOfflineSnapshot();
      return {
        reminders: Array.isArray(parsed.reminders) ? parsed.reminders : fallback.reminders,
        waterLogs: parsed.waterLogs && typeof parsed.waterLogs === 'object' ? parsed.waterLogs : {},
        clips: Array.isArray(parsed.clips) ? parsed.clips : [],
        software:
          Array.isArray(parsed.software) && parsed.software.length > 0
            ? parsed.software
            : fallback.software,
        settings: { ...DEFAULT_SETTINGS, ...(parsed.settings || {}) },
        savedAt: Number(parsed.savedAt) || Date.now(),
      };
    }
  } catch {
    // ignore corrupt cache
  }
  return getDefaultOfflineSnapshot();
}

export function saveOfflineSnapshot(snapshot: Omit<OfflineSnapshot, 'savedAt'>) {
  try {
    const data: OfflineSnapshot = {
      ...snapshot,
      savedAt: Date.now(),
    };
    localStorage.setItem(STATE_KEY, JSON.stringify(data));
  } catch {
    // quota or private browsing
  }
}

export function isOfflineDirty(): boolean {
  try {
    return localStorage.getItem(DIRTY_KEY) === '1';
  } catch {
    return false;
  }
}

export function setOfflineDirty(dirty: boolean) {
  try {
    if (dirty) localStorage.setItem(DIRTY_KEY, '1');
    else localStorage.removeItem(DIRTY_KEY);
  } catch {
    // ignore
  }
}

export function createLocalId(prefix = 'id'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}
