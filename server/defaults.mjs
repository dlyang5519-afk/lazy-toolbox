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

export const DEFAULT_SETTINGS = {
  autoExpireDays: 7,
  pcNativeToast: true,
  autoSyncClipboard: true,
  launcherHotkey: 'Alt+Q',
  clipboardHotkey: 'Alt+V',
  pasteFileHotkey: 'Alt+S',
  pinImageHotkey: 'Alt+P',
  topmostHotkey: 'Alt+T',
  desktopPeekHotkey: 'Alt+D',
  dock: DEFAULT_DOCK_SETTINGS,
  pushUrl: '',
  pushType: 'auto',
  githubMirror: 'https://gh-proxy.com/',
  useMirror: true,
};

export function normalizeDockSettings(raw, fallback = DEFAULT_DOCK_SETTINGS) {
  const base = { ...DEFAULT_DOCK_SETTINGS, ...fallback };
  const src = raw || {};
  const ratio = Number(src.yRatio ?? base.yRatio);
  const widgets = {};
  for (const [key, value] of Object.entries(DEFAULT_DOCK_SETTINGS.widgets)) {
    widgets[key] = Boolean(src.widgets?.[key] ?? base.widgets?.[key] ?? value);
  }
  return {
    enabled: Boolean(src.enabled ?? base.enabled),
    edge: ['left', 'right'].includes(src.edge) ? src.edge : base.edge,
    triggerMode: ['click', 'hover'].includes(src.triggerMode) ? src.triggerMode : base.triggerMode,
    yRatio: Number.isFinite(ratio) ? Math.min(0.88, Math.max(0.08, Number(ratio.toFixed(4)))) : base.yRatio,
    hideInFullscreen: Boolean(src.hideInFullscreen ?? base.hideInFullscreen),
    widgets,
  };
}

export function normalizeSettings(raw = {}, base = DEFAULT_SETTINGS) {
  const settings = { ...base, dock: normalizeDockSettings(raw?.dock, base.dock) };
  for (const [key, initial] of Object.entries(DEFAULT_SETTINGS)) {
    const value = raw?.[key];
    if (value === undefined || key === 'dock') continue;
    if (typeof initial === 'boolean') settings[key] = Boolean(value);
    else if (key === 'autoExpireDays') settings[key] = Math.min(90, Math.max(1, Number(value) || 7));
    else if (key === 'pushType') settings[key] = ['bark', 'ntfy'].includes(value) ? value : 'auto';
    else settings[key] = String(value ?? '').trim();
  }
  return settings;
}

export function getDefaultDb() {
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
    settings: normalizeSettings(),
    appliedActions: {},
    appliedClipOps: {},
    deletedReminders: {},
    revision: 0,
  };
}

