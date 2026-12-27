import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const ROOT_DIR = path.resolve(__dirname, '..');
let activeDataDir = process.env.LAZYBOX_DATA_DIR
  ? path.resolve(process.env.LAZYBOX_DATA_DIR)
  : path.join(ROOT_DIR, 'data');

export function getDataDir() {
  return activeDataDir;
}

export function getUploadsDir() {
  return path.join(activeDataDir, 'uploads');
}

export function getMediaTmpDir() {
  return path.join(activeDataDir, 'media-tmp');
}

export function getDbPath() {
  return path.join(activeDataDir, 'db.json');
}

export function initStore(customDataDir) {
  if (customDataDir) {
    activeDataDir = path.resolve(customDataDir);
    cachedDb = null;
  }
  ensureDirs();
}

export function ensureDirs() {
  fs.mkdirSync(getDataDir(), { recursive: true });
  fs.mkdirSync(getUploadsDir(), { recursive: true });
  fs.mkdirSync(getMediaTmpDir(), { recursive: true });
}

export function createId(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

export function getLocalDateKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getLocalTimeHM(date = new Date()) {
  const h = String(date.getHours()).padStart(2, '0');
  const m = String(date.getMinutes()).padStart(2, '0');
  return `${h}:${m}`;
}

export function getDefaultSoftwareList() {
  return [
    {
      id: 'sw_arke',
      name: 'Arke',
      type: 'github',
      repo: 'Koimsurai/Arke',
      tag: '文件管理',
      desc: 'Rust + GPU 极速文件管理器，自带类 Everything 全盘秒搜与空格预览',
      builtin: true,
    },
    {
      id: 'sw_pasteex',
      name: 'PasteEx',
      type: 'github',
      repo: 'huiyadanli/PasteEx',
      tag: '剪贴板',
      desc: '在 Windows 桌面或任意文件夹内直接将剪贴板图片粘贴为文件',
      builtin: true,
    },
    {
      id: 'sw_powertoys',
      name: 'PowerToys',
      type: 'github',
      repo: 'microsoft/PowerToys',
      tag: '系统增强',
      desc: '微软官方开源套件：解除文件占用、分屏、窗口裁剪置顶、高级粘贴',
      builtin: true,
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
    },
    {
      id: 'sw_twinkle_tray',
      name: 'Twinkle Tray',
      type: 'github',
      repo: 'xanderfrangos/twinkle-tray',
      tag: '显示器',
      desc: '任务栏直接调节外接显示器物理亮度，告别盲摸背面按键',
      builtin: true,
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
    },
    {
      id: 'sw_localsend',
      name: 'LocalSend',
      type: 'github',
      repo: 'localsend/localsend',
      tag: '局域网传文件',
      desc: '手机与电脑局域网满速互传原图和大文件，支持 Windows 与安卓 APK',
      builtin: true,
    },
    {
      id: 'sw_droppoint',
      name: 'DropPoint',
      type: 'github',
      repo: 'GameGodS3/DropPoint',
      tag: '暂存架',
      desc: '跨文件夹拖拽文件时的轻量悬浮暂存架，拖进去统一搬走',
      builtin: true,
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
    },
    {
      id: 'sw_stirling_pdf',
      name: 'Stirling-PDF',
      type: 'github',
      repo: 'Stirling-Tools/Stirling-PDF',
      tag: 'PDF 工具箱',
      desc: '开源本地 PDF 全能箱：合并、拆分、压缩、转 Word、去水印全免费',
      builtin: true,
    },
  ];
}

export const DEFAULT_DOCK_SETTINGS = {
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
};

export function normalizeDockSettings(raw, fallback = DEFAULT_DOCK_SETTINGS) {
  const base = fallback && typeof fallback === 'object' ? fallback : DEFAULT_DOCK_SETTINGS;
  const src = raw && typeof raw === 'object' ? raw : {};
  const baseWidgets =
    base.widgets && typeof base.widgets === 'object' ? base.widgets : DEFAULT_DOCK_SETTINGS.widgets;
  const srcWidgets = src.widgets && typeof src.widgets === 'object' ? src.widgets : {};

  const edge = src.edge === 'left' || src.edge === 'right' ? src.edge : base.edge === 'left' ? 'left' : 'right';
  const triggerMode =
    src.triggerMode === 'hover' || src.triggerMode === 'click'
      ? src.triggerMode
      : base.triggerMode === 'click'
        ? 'click'
        : 'hover';

  const rawRatio = Number(src.yRatio);
  const baseRatio = Number(base.yRatio);
  const resolvedRatio = Number.isFinite(rawRatio)
    ? rawRatio
    : Number.isFinite(baseRatio)
      ? baseRatio
      : DEFAULT_DOCK_SETTINGS.yRatio;
  const yRatio = Math.min(0.88, Math.max(0.08, Number(resolvedRatio.toFixed(4))));

  return {
    enabled: src.enabled !== undefined ? Boolean(src.enabled) : base.enabled !== false,
    edge,
    yRatio,
    triggerMode,
    hideInFullscreen:
      src.hideInFullscreen !== undefined
        ? Boolean(src.hideInFullscreen)
        : base.hideInFullscreen !== false,
    widgets: {
      clipboard:
        srcWidgets.clipboard !== undefined
          ? Boolean(srcWidgets.clipboard)
          : baseWidgets.clipboard !== false,
      dropZone:
        srcWidgets.dropZone !== undefined
          ? Boolean(srcWidgets.dropZone)
          : baseWidgets.dropZone !== false,
      shelf:
        srcWidgets.shelf !== undefined
          ? Boolean(srcWidgets.shelf)
          : baseWidgets.shelf !== false,
      windowControl:
        srcWidgets.windowControl !== undefined
          ? Boolean(srcWidgets.windowControl)
          : baseWidgets.windowControl !== false,
      quickActions:
        srcWidgets.quickActions !== undefined
          ? Boolean(srcWidgets.quickActions)
          : baseWidgets.quickActions !== false,
      quickCheckin:
        srcWidgets.quickCheckin !== undefined
          ? Boolean(srcWidgets.quickCheckin)
          : baseWidgets.quickCheckin !== false,
      keepAwake:
        srcWidgets.keepAwake !== undefined
          ? Boolean(srcWidgets.keepAwake)
          : Boolean(baseWidgets.keepAwake),
    },
  };
}

function getDefaultDb() {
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
        createdAt: Date.now(),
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
        createdAt: Date.now(),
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
        createdAt: Date.now(),
      },
    ],
    waterLogs: {},
    clips: [],
    software: getDefaultSoftwareList(),
    dismissedBuiltinSoftwareIds: [],
    settings: {
      autoExpireDays: 7,
      pcNativeToast: true,
      autoSyncClipboard: true,
      launcherHotkey: 'Alt+Q',
      clipboardHotkey: 'Alt+V',
      pasteFileHotkey: 'Alt+S',
      pinImageHotkey: 'Alt+P',
      topmostHotkey: 'Alt+T',
      dock: normalizeDockSettings(DEFAULT_DOCK_SETTINGS),
      pushUrl: '',
      pushType: 'auto',
      githubMirror: 'https://gh-proxy.com/',
      useMirror: true,
    },
  };
}

let cachedDb = null;

function normalizeDb(raw) {
  const defaults = getDefaultDb();
  const dismissedBuiltinSoftwareIds = Array.isArray(raw?.dismissedBuiltinSoftwareIds)
    ? raw.dismissedBuiltinSoftwareIds
    : [];
  const software =
    Array.isArray(raw?.software) && raw.software.length > 0
      ? [...raw.software]
      : [...defaults.software];

  // Idempotently append newly added builtin software unless the user explicitly dismissed it
  const existingIds = new Set(software.map((item) => item?.id).filter(Boolean));
  const dismissedSet = new Set(dismissedBuiltinSoftwareIds);
  for (const builtinItem of getDefaultSoftwareList()) {
    if (!existingIds.has(builtinItem.id) && !dismissedSet.has(builtinItem.id)) {
      software.push(builtinItem);
      existingIds.add(builtinItem.id);
    }
  }

  const db = {
    reminders: Array.isArray(raw?.reminders) ? raw.reminders : defaults.reminders,
    waterLogs: raw?.waterLogs && typeof raw.waterLogs === 'object' ? raw.waterLogs : {},
    clips: Array.isArray(raw?.clips) ? raw.clips : [],
    software,
    dismissedBuiltinSoftwareIds,
    settings: {
      ...defaults.settings,
      ...(raw?.settings && typeof raw.settings === 'object' ? raw.settings : {}),
      dock: normalizeDockSettings(raw?.settings?.dock, defaults.settings.dock),
    },
  };
  return db;
}

function writeDbAtomic(db) {
  ensureDirs();
  const dbPath = getDbPath();
  const tmpPath = `${dbPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmpPath, dbPath);
  cachedDb = db;
}

export function readDb() {
  ensureDirs();
  if (cachedDb) return cachedDb;
  const dbPath = getDbPath();
  if (!fs.existsSync(dbPath)) {
    const initial = getDefaultDb();
    writeDbAtomic(initial);
    return initial;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
    cachedDb = normalizeDb(parsed);
    return cachedDb;
  } catch (err) {
    console.error('[store] db.json parse failed, backing up and recreating:', err);
    try {
      fs.copyFileSync(dbPath, `${dbPath}.corrupt.${Date.now()}.bak`);
    } catch {
      // ignore backup errors
    }
    const initial = getDefaultDb();
    writeDbAtomic(initial);
    return initial;
  }
}

export function mutateDb(mutator) {
  const db = readDb();
  const result = mutator(db);
  writeDbAtomic(db);
  return result;
}

export function removeStoredFile(storedName) {
  if (!storedName) return;
  const safeName = path.basename(storedName);
  const fullPath = path.join(getUploadsDir(), safeName);
  try {
    if (fs.existsSync(fullPath)) {
      fs.unlinkSync(fullPath);
    }
  } catch (err) {
    console.error('[store] failed to unlink file:', fullPath, err.message);
  }
}

export function cleanupExpiredClips() {
  const now = Date.now();
  let removedCount = 0;
  mutateDb((db) => {
    const keep = [];
    for (const clip of db.clips) {
      const expired = !clip.pinned && clip.expiresAt && clip.expiresAt <= now;
      if (expired) {
        if (clip.storedName) {
          removeStoredFile(clip.storedName);
        }
        removedCount += 1;
      } else {
        keep.push(clip);
      }
    }
    db.clips = keep;
  });
  return removedCount;
}
