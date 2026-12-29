function createTrayManager({
  Menu,
  Tray,
  nativeImage,
  getIconPath,
  appUrl,
  getServerHandle,
  clipboardSync,
  launcher,
  dockManager,
  dimmerManager,
  pasteToFileManager,
  pinImageManager,
  windowManager,
  autoStart,
  showMainWindow,
  showSimpleNotification,
  onQuit,
}) {
  let tray = null;

  function rebuild() {
    if (!tray) return;
    const hs = launcher.getHotkeyStatus();
    const lKey = hs.launcherHotkey && hs.launcherHotkey !== 'off' ? ` (${hs.launcherHotkey})` : '';
    const cKey =
      hs.clipboardHotkey && hs.clipboardHotkey !== 'off' ? ` (${hs.clipboardHotkey})` : '';
    const pKey =
      hs.pasteFileHotkey && hs.pasteFileHotkey !== 'off' ? ` (${hs.pasteFileHotkey})` : '';
    const pinKey =
      hs.pinImageHotkey && hs.pinImageHotkey !== 'off' ? ` (${hs.pinImageHotkey})` : '';
    const peekKey =
      hs.desktopPeekHotkey && hs.desktopPeekHotkey !== 'off' ? ` (${hs.desktopPeekHotkey})` : '';
    const peekState = windowManager?.getDesktopPeekState?.() || { active: false, count: 0 };
    const ctWindows = windowManager?.getClickThroughWindows?.() || [];
    const dimmerState = dimmerManager?.getState?.() || { enabled: false, level: 35 };

    const extraWindowItems = [];
    if (ctWindows.length > 0) {
      extraWindowItems.push({
        label: `恢复穿透窗口 (${ctWindows.length})`,
        click: () => {
          windowManager?.restoreAllClickThrough?.();
          dockManager?.refresh?.();
          rebuild();
        },
      });
    }

    const menu = Menu.buildFromTemplate([
      { label: `快速呼出面板${lKey}`, click: () => launcher.open('launch') },
      { label: `剪贴板历史${cKey}`, click: () => launcher.open('clipboard') },
      { label: '打开懒人工具箱', click: () => showMainWindow() },
      {
        label: '显示侧边悬浮窗',
        type: 'checkbox',
        checked: Boolean(dockManager?.isEnabled?.()),
        click: () => dockManager?.toggleEnabled?.(),
      },
      { type: 'separator' },
      {
        label: `剪贴板存为文件${pKey}`,
        click: () => pasteToFileManager?.pasteNow(),
      },
      {
        label: `剪贴板图片贴屏${pinKey}`,
        click: () => pinImageManager?.pinFromClipboardOrClip(),
      },
      {
        label: peekState.active
          ? `还原收起的窗口 (${peekState.count})${peekKey}`
          : `桌面闪现${peekKey}`,
        click: () => {
          const res = windowManager?.toggleDesktopPeek?.();
          if (res?.action === 'empty') {
            showSimpleNotification?.('没有可收起的窗口', '桌面已经是空的了');
          }
          dockManager?.refresh?.();
          rebuild();
        },
      },
      ...extraWindowItems,
      {
        label: '救援跑飞的窗口',
        click: () => {
          const res = windowManager?.rescueAllOffscreenWindows?.();
          showSimpleNotification?.(
            res?.count > 0 ? `已拉回 ${res.count} 个窗口` : '没有跑出屏幕的窗口',
            res?.count > 0 ? (res.rescuedTitles || []).slice(0, 3).join('、') : '所有窗口都在可见范围内'
          );
        },
      },
      { type: 'separator' },
      {
        label: dimmerState.enabled ? `深夜护眼暗屏 (${dimmerState.level}%)` : '深夜护眼暗屏',
        type: 'checkbox',
        checked: Boolean(dimmerState.enabled),
        click: () => {
          dimmerManager?.toggle?.();
          dockManager?.refresh?.();
          rebuild();
        },
      },
      {
        label: '保持屏幕常亮',
        type: 'checkbox',
        checked: launcher.isKeepAwake(),
        click: () => launcher.toggleKeepAwake(),
      },
      {
        label: '复制手机局域网地址',
        click: async () => {
          try {
            const serverHandle = getServerHandle();
            const url = serverHandle ? await serverHandle.getLanUrl() : appUrl;
            clipboardSync.writeText(url);
            showSimpleNotification('已复制手机连接地址', url);
          } catch {
            showSimpleNotification('获取地址失败', '请打开窗口查看二维码');
          }
        },
      },
      {
        label: '开机自动启动',
        type: 'checkbox',
        checked: autoStart.getEnabled(),
        click: (item) => autoStart.setEnabled(item.checked),
      },
      { type: 'separator' },
      { label: '彻底退出', click: () => onQuit() },
    ]);
    tray.setContextMenu(menu);
  }

  function create() {
    const iconPath = getIconPath();
    const image = iconPath ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty();
    tray = new Tray(image);
    tray.setToolTip('懒人工具箱');
    rebuild();
    tray.on('click', () => showMainWindow());
    tray.on('double-click', () => showMainWindow());
  }

  return { create, rebuild };
}

module.exports = { createTrayManager };
