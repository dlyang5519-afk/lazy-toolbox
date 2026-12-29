const api = window.lazyDock;

const state = {
  appUrl: 'http://127.0.0.1:3838',
  theme: 'light',
  mode: 'collapsed',
  dragKind: 'other',
  pinned: false,
  keepAwake: false,
  hasNewClip: false,
  clips: [],
  shelfItems: [],
  activeWindow: null,
  desktopPeek: { active: false, count: 0 },
  clickThroughWindows: [],
  dimmer: { enabled: false, level: 35 },
  waterToday: 0,
  waterGoal: 8,
  pendingMeds: [],
  config: {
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
  shelfMsg: '',
  copiedClipId: null,
  waterFlash: false,
  dropDoneMsg: '',
};

const earView = document.getElementById('earView');
const earPill = document.getElementById('earPill');
const drawerWrap = document.getElementById('drawerWrap');
const panel = document.getElementById('panel');
const dragHeader = document.getElementById('dragHeader');
const headerTitle = document.getElementById('headerTitle');
const headerActions = document.getElementById('headerActions');
const pinBtn = document.getElementById('pinBtn');
const custBtn = document.getElementById('custBtn');
const mainBtn = document.getElementById('mainBtn');
const customizePanel = document.getElementById('customizePanel');
const widgetChips = document.getElementById('widgetChips');
const edgeLeftBtn = document.getElementById('edgeLeftBtn');
const edgeRightBtn = document.getElementById('edgeRightBtn');
const trigHoverBtn = document.getElementById('trigHoverBtn');
const trigClickBtn = document.getElementById('trigClickBtn');
const fsToggleBtn = document.getElementById('fsToggleBtn');
const hideDockBtn = document.getElementById('hideDockBtn');
const widgetsBody = document.getElementById('widgetsBody');
const dropView = document.getElementById('dropView');

let dimTimer = null;
let hoverTimer = null;
let customizeOpen = false;
let earPointerDown = false;
let earMoved = false;
let earDownX = 0;
let earDownY = 0;
let headerDragging = false;
let dragRaf = 0;
let viewToken = 0;
const reduceMotion = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const pendingCheckinKeys = new Set();

function queueDragMove() {
  if (dragRaf) return;
  dragRaf = requestAnimationFrame(() => {
    dragRaf = 0;
    api.dragMove();
  });
}

// Static Lucide line icons (safe to inject via innerHTML; user text always uses textContent)
function svgIcon(inner, size = 16) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
}
const ICON = {
  clipboard: svgIcon('<rect width="8" height="4" x="8" y="2" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/>', 15),
  file: svgIcon('<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>', 15),
  folder: svgIcon('<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>', 14),
  fileSm: svgIcon('<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>', 14),
  package: svgIcon('<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>', 16),
  phone: svgIcon('<rect width="14" height="20" x="5" y="2" rx="2"/><path d="M12 18h.01"/>', 16),
  image: svgIcon('<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.09-3.09a2 2 0 0 0-2.82 0L6 21"/>', 16),
  film: svgIcon('<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M7 3v18M17 3v18M3 7.5h4M3 12h18M3 16.5h4M17 7.5h4M17 16.5h4"/>', 16),
  droplet: svgIcon('<path d="M12 22a7 7 0 0 0 7-7c0-2-1-3.9-3-5.5s-3.5-4-4-6.5c-.5 2.5-2 4.9-4 6.5C6 11.1 5 13 5 15a7 7 0 0 0 7 7z"/>', 15),
  pill: svgIcon('<path d="m10.5 20.5 10-10a4.95 4.95 0 1 0-7-7l-10 10a4.95 4.95 0 1 0 7 7Z"/><path d="m8.5 8.5 7 7"/>', 15),
  coffee: svgIcon('<path d="M10 2v2M14 2v2M6 2v2"/><path d="M16 8a1 1 0 0 1 1 1v8a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1h14a4 4 0 1 1 0 8h-1"/>', 15),
  search: svgIcon('<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>', 16),
  history: svgIcon('<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>', 16),
  fileDown: svgIcon('<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M12 18v-6"/><path d="m9 15 3 3 3-3"/>', 16),
  pin: svgIcon('<line x1="12" y1="17" x2="12" y2="22"/><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z"/>', 16),
  pinSm: svgIcon('<line x1="12" y1="17" x2="12" y2="22"/><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z"/>', 12),
  appWindow: svgIcon('<rect x="2" y="4" width="20" height="16" rx="2"/><path d="M10 4v4M2 8h20M6 4v4"/>', 16),
  clock: svgIcon('<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>', 16),
  check: svgIcon('<path d="M20 6 9 17l-5-5"/>', 15),
  opacity: svgIcon('<circle cx="12" cy="12" r="10"/><path d="M12 2a10 10 0 0 1 0 20z" fill="currentColor"/>', 16),
  move: svgIcon('<path d="M5 9l-3 3 3 3M9 5l3-3 3 3M15 19l-3 3-3-3M19 9l3 3-3 3M2 12h20M12 2v20"/>', 16),
  pointerOff: svgIcon('<path d="m3 3 7.07 16.97 2.51-7.39 7.39-2.51L3 3z"/><path d="m13 13 6 6"/>', 16),
  layers: svgIcon('<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 15h18"/>', 16),
  moon: svgIcon('<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>', 16),
};

function makeTile({ icon, label, active = false, onClick }) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = active ? 'tile on' : 'tile';
  btn.innerHTML = icon;
  const span = document.createElement('span');
  span.textContent = label;
  btn.appendChild(span);
  btn.onclick = onClick;
  return btn;
}

// ===== Extensible Widget Registry =====
const DOCK_WIDGET_REGISTRY = [
  {
    id: 'clipboard',
    label: '最新剪贴板',
    render: () => {
      const box = document.createElement('div');
      box.className = 'widget';
      const head = document.createElement('div');
      head.className = 'widget-head';
      head.innerHTML = '<span>最新剪贴板</span>';
      const histBtn = document.createElement('button');
      histBtn.type = 'button';
      histBtn.className = 'link-btn';
      histBtn.textContent = '历史';
      histBtn.onclick = () => api.openLauncher('clipboard');
      head.appendChild(histBtn);
      box.appendChild(head);

      const items = (state.clips || []).slice(0, 2);
      if (!items.length) {
        const empty = document.createElement('div');
        empty.className = 'empty-hint';
        empty.textContent = '暂无剪贴板记录';
        box.appendChild(empty);
        return box;
      }

      const list = document.createElement('div');
      list.className = 'clip-list';
      for (const clip of items) {
        const row = document.createElement('div');
        row.className = 'clip-item';
        row.title = clip.kind === 'text' ? '点击复制' : '点击复制/定位，按住可直接拖出';
        if (clip.kind !== 'text' && clip.storedName) {
          row.draggable = true;
          row.ondragstart = (e) => {
            e.preventDefault();
            api.startClipDrag(clip.id);
          };
        }
        if (clip.kind === 'image' && clip.storedName) {
          const img = document.createElement('img');
          img.className = 'clip-thumb';
          img.src = clip.thumbnail;
          img.alt = '';
          row.appendChild(img);
        } else {
          const ic = document.createElement('div');
          ic.className = 'clip-icon';
          ic.innerHTML = clip.kind === 'file' ? ICON.file : ICON.clipboard;
          row.appendChild(ic);
        }

        const txt = document.createElement('div');
        txt.className = 'clip-text';
        txt.textContent =
          clip.kind === 'text'
            ? String(clip.text || '').replace(/\s+/g, ' ').trim()
            : clip.fileName || (clip.kind === 'image' ? '图片' : '文件');
        row.appendChild(txt);

        if (state.copiedClipId === clip.id) {
          const tag = document.createElement('span');
          tag.className = 'clip-tag';
          tag.textContent = '已复制';
          row.appendChild(tag);
        } else if (clip.kind === 'image' && clip.storedName) {
          const pinImgBtn = document.createElement('button');
          pinImgBtn.type = 'button';
          pinImgBtn.className = 'clip-pin-btn';
          pinImgBtn.title = '图片贴屏';
          pinImgBtn.innerHTML = ICON.pinSm;
          pinImgBtn.onclick = (e) => {
            e.stopPropagation();
            api.pinImage(clip.id);
          };
          row.appendChild(pinImgBtn);
        }

        row.onclick = async () => {
          const res = await api.copyClip(clip.id);
          if (res && res.ok) {
            state.copiedClipId = clip.id;
            renderWidgets();
            setTimeout(() => {
              if (state.copiedClipId === clip.id) {
                state.copiedClipId = null;
                renderWidgets();
              }
            }, 1200);
          }
        };
        list.appendChild(row);
      }
      box.appendChild(list);
      return box;
    },
  },
  {
    id: 'quickCheckin',
    label: '快捷打卡',
    render: () => {
      const box = document.createElement('div');
      box.className = 'widget';

      const wRow = document.createElement('div');
      wRow.className = 'checkin-row';
      const wMeta = document.createElement('div');
      wMeta.className = 'checkin-meta';
      const wIc = document.createElement('span');
      wIc.className = 'row-ic accent';
      wIc.innerHTML = ICON.droplet;
      const wText = document.createElement('span');
      wText.textContent = `今日喝水 ${state.waterToday} / ${state.waterGoal}`;
      wMeta.appendChild(wIc);
      wMeta.appendChild(wText);
      const wBtn = document.createElement('button');
      wBtn.type = 'button';
      wBtn.className = state.waterFlash ? 'mini-btn ok' : 'mini-btn';
      wBtn.textContent = state.waterFlash ? '✓ +1' : '+1';
      wBtn.onclick = async () => {
        await api.logWater();
        state.waterFlash = true;
        renderWidgets();
        setTimeout(() => {
          state.waterFlash = false;
          renderWidgets();
        }, 900);
      };
      wRow.appendChild(wMeta);
      wRow.appendChild(wBtn);
      box.appendChild(wRow);

      const nextMed = (state.pendingMeds || [])[0];
      if (nextMed) {
        const mRow = document.createElement('div');
        mRow.className = 'checkin-row';
        const mMeta = document.createElement('div');
        mMeta.className = 'checkin-meta';
        const mIc = document.createElement('span');
        mIc.className = 'row-ic accent';
        mIc.innerHTML = ICON.pill;
        const mSpan = document.createElement('span');
        mSpan.textContent = `${nextMed.title} ${nextMed.time}`;
        mMeta.appendChild(mIc);
        mMeta.appendChild(mSpan);
        const mBtn = document.createElement('button');
        mBtn.type = 'button';
        const medKey = `${nextMed.reminderId}::${nextMed.slotKey}`;
        const alreadyChecked = pendingCheckinKeys.has(medKey);
        mBtn.className = alreadyChecked ? 'mini-btn ok' : 'mini-btn';
        mBtn.textContent = alreadyChecked ? '✓' : '打卡';
        mBtn.disabled = alreadyChecked;
        mBtn.onclick = async () => {
          if (pendingCheckinKeys.has(medKey)) return;
          pendingCheckinKeys.add(medKey);
          mBtn.textContent = '✓';
          mBtn.classList.add('ok');
          mBtn.disabled = true;
          try {
            const res = await api.checkinReminder(nextMed.reminderId, nextMed.slotKey);
            if (!res || !res.ok) {
              pendingCheckinKeys.delete(medKey);
              renderWidgets();
            }
          } catch {
            pendingCheckinKeys.delete(medKey);
            renderWidgets();
          } finally {
            pendingCheckinKeys.delete(medKey);
          }
        };
        mRow.appendChild(mMeta);
        mRow.appendChild(mBtn);
        box.appendChild(mRow);
      }
      return box;
    },
  },
  {
    id: 'shelf',
    label: '文件暂存架',
    render: () => {
      const box = document.createElement('div');
      box.className = 'widget';
      const head = document.createElement('div');
      head.className = 'widget-head';
      head.innerHTML = `<span>文件暂存架 (${(state.shelfItems || []).length})</span>`;
      if ((state.shelfItems || []).length > 0) {
        const clr = document.createElement('button');
        clr.type = 'button';
        clr.className = 'link-btn';
        clr.textContent = '清空';
        clr.onclick = () => api.shelfClear();
        head.appendChild(clr);
      }
      box.appendChild(head);

      const items = state.shelfItems || [];
      if (items.length === 0) {
        const dz = document.createElement('div');
        dz.className = 'shelf-drop';
        dz.textContent = state.shelfMsg || '把文件拖到这里临时攒一起';
        dz.ondragover = (e) => { e.preventDefault(); dz.classList.add('over'); };
        dz.ondragleave = () => dz.classList.remove('over');
        dz.ondrop = (e) => {
          e.preventDefault(); e.stopPropagation(); dz.classList.remove('over');
          const paths = Array.from(e.dataTransfer?.files || []).map((f) => api.getFilePath(f)).filter(Boolean);
          if (paths.length) api.shelfAdd(paths);
        };
        box.appendChild(dz);
        return box;
      }

      const list = document.createElement('div');
      list.className = 'shelf-list';
      list.ondragover = (e) => { e.preventDefault(); };
      list.ondrop = (e) => {
        e.preventDefault(); e.stopPropagation();
        const paths = Array.from(e.dataTransfer?.files || []).map((f) => api.getFilePath(f)).filter(Boolean);
        if (paths.length) api.shelfAdd(paths);
      };
      for (const it of items) {
        const row = document.createElement('div');
        row.className = 'shelf-row';
        row.draggable = true;
        row.title = it.path;
        row.ondragstart = (e) => { e.preventDefault(); api.shelfDragOne(it.id); };
        const ic = document.createElement('span');
        ic.className = 'row-ic';
        ic.innerHTML = it.isDir ? ICON.folder : ICON.fileSm;
        const nm = document.createElement('span');
        nm.className = 'shelf-name';
        nm.textContent = it.name;
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'shelf-del';
        del.textContent = '×';
        del.onclick = (e) => { e.stopPropagation(); api.shelfRemove(it.id); };
        row.appendChild(ic);
        row.appendChild(nm);
        row.appendChild(del);
        list.appendChild(row);
      }
      box.appendChild(list);

      const acts = document.createElement('div');
      acts.className = 'shelf-actions';
      const dragAll = document.createElement('button');
      dragAll.type = 'button';
      dragAll.className = 'mini-btn';
      dragAll.draggable = true;
      dragAll.textContent = '全拖出';
      dragAll.ondragstart = (e) => { e.preventDefault(); api.shelfDragAll(); };

      const zipBtn = document.createElement('button');
      zipBtn.type = 'button';
      zipBtn.className = 'mini-btn';
      zipBtn.textContent = '打ZIP';
      zipBtn.onclick = async () => {
        const res = await api.shelfZip();
        state.shelfMsg = res?.ok ? `已打包 ${res.fileName}` : (res?.error || '打包失败');
        zipBtn.textContent = res?.ok ? '✓ 已打包' : '失败';
        setTimeout(() => { zipBtn.textContent = '打ZIP'; state.shelfMsg = ''; }, 1300);
      };

      const phoneBtn = document.createElement('button');
      phoneBtn.type = 'button';
      phoneBtn.className = 'mini-btn';
      phoneBtn.textContent = '发手机';
      phoneBtn.onclick = async () => {
        const res = await api.shelfSendPhone();
        phoneBtn.textContent = res?.ok ? `✓ ${res.count}` : '无文件';
        setTimeout(() => { phoneBtn.textContent = '发手机'; }, 1200);
      };
      acts.appendChild(dragAll);
      acts.appendChild(zipBtn);
      acts.appendChild(phoneBtn);
      box.appendChild(acts);
      return box;
    },
  },
  {
    id: 'windowControl',
    label: '窗口管控',
    render: () => {
      const box = document.createElement('div');
      box.className = 'widget';
      const head = document.createElement('div');
      head.className = 'widget-head';
      head.innerHTML = '<span>窗口管控</span>';
      box.appendChild(head);

      const aw = state.activeWindow;
      const title = document.createElement('div');
      title.className = 'win-title';
      title.textContent = aw?.title ? `当前：${aw.title}` : '切换任意窗口后可置顶/调透';
      box.appendChild(title);

      const ctList = Array.isArray(state.clickThroughWindows) ? state.clickThroughWindows : [];
      if (ctList.length > 0) {
        const banner = document.createElement('div');
        banner.className = 'ct-banner';
        const ctText = document.createElement('span');
        ctText.className = 'ct-text';
        ctText.textContent = ctList.length === 1
          ? `穿透中：${ctList[0].title}`
          : `${ctList.length} 个窗口穿透中`;
        const ctBtn = document.createElement('button');
        ctBtn.type = 'button';
        ctBtn.className = 'ct-restore-btn';
        ctBtn.textContent = '恢复点击';
        ctBtn.onclick = () => api.windowRestoreClickThrough(ctList.length === 1 ? ctList[0].hwnd : '');
        banner.appendChild(ctText);
        banner.appendChild(ctBtn);
        box.appendChild(banner);
      }

      const grid = document.createElement('div');
      grid.className = 'win-grid';

      const op = Number(aw?.opacity) || 100;
      const peek = state.desktopPeek || { active: false, count: 0 };
      const dim = state.dimmer || { enabled: false, level: 35 };

      grid.appendChild(makeTile({
        icon: ICON.pin,
        label: aw?.isTopmost ? '已置顶' : '置顶',
        active: Boolean(aw?.isTopmost),
        onClick: () => api.windowTopmost(),
      }));
      grid.appendChild(makeTile({
        icon: ICON.opacity,
        label: op < 95 ? `透 ${op}%` : '透明度',
        active: op < 95,
        onClick: () => api.windowOpacity(),
      }));
      grid.appendChild(makeTile({
        icon: ICON.pointerOff,
        label: aw?.isClickThrough ? '取消穿透' : ctList.length > 0 ? '恢复穿透' : '穿透',
        active: Boolean(aw?.isClickThrough || ctList.length > 0),
        onClick: () => {
          if (!aw?.isClickThrough && ctList.length > 0) {
            api.windowRestoreClickThrough('');
          } else {
            api.windowClickThrough();
          }
        },
      }));
      grid.appendChild(makeTile({
        icon: ICON.layers,
        label: peek.active ? `还原 ${peek.count} 窗` : '桌面闪现',
        active: Boolean(peek.active),
        onClick: () => api.desktopPeek(),
      }));
      grid.appendChild(makeTile({
        icon: ICON.moon,
        label: dim.enabled ? `暗屏 ${dim.level}%` : '护眼暗屏',
        active: Boolean(dim.enabled),
        onClick: () => api.dimmerToggle(),
      }));
      grid.appendChild(makeTile({
        icon: ICON.move,
        label: '拉回跑飞',
        onClick: () => api.windowRescue(),
      }));
      box.appendChild(grid);

      if (dim.enabled) {
        const dimRow = document.createElement('div');
        dimRow.className = 'dimmer-row';
        const dimLabel = document.createElement('span');
        dimLabel.className = 'dimmer-label';
        dimLabel.textContent = '暗度';
        const slider = document.createElement('input');
        slider.type = 'range';
        slider.className = 'dimmer-slider';
        slider.min = '10';
        slider.max = '70';
        slider.step = '5';
        slider.value = String(dim.level);
        const valText = document.createElement('span');
        valText.className = 'dimmer-val';
        valText.textContent = `${dim.level}%`;
        let levelTimer = null;
        slider.oninput = () => {
          const next = Number(slider.value) || 35;
          valText.textContent = `${next}%`;
          if (levelTimer) clearTimeout(levelTimer);
          levelTimer = setTimeout(() => api.dimmerLevel(next), 40);
        };
        slider.onchange = () => {
          if (levelTimer) { clearTimeout(levelTimer); levelTimer = null; }
          api.dimmerLevel(Number(slider.value) || 35);
        };
        dimRow.appendChild(dimLabel);
        dimRow.appendChild(slider);
        dimRow.appendChild(valText);
        box.appendChild(dimRow);
      }
      return box;
    },
  },
  {
    id: 'quickActions',
    label: '快捷入口',
    render: () => {
      const box = document.createElement('div');
      box.className = 'widget';
      const grid = document.createElement('div');
      grid.className = 'action-grid';
      const actions = [
        { icon: ICON.search, label: '秒开面板', run: () => api.openLauncher('launch') },
        { icon: ICON.history, label: '剪贴历史', run: () => api.openLauncher('clipboard') },
        { icon: ICON.fileDown, label: '贴图存桌', run: () => api.pasteToFile() },
        { icon: ICON.pin, label: '图片贴屏', run: () => api.pinImage('') },
        { icon: ICON.appWindow, label: '主窗口', run: () => api.openMain('reminders') },
        { icon: ICON.clock, label: '最近文件', run: () => api.openLauncher('files') },
      ];
      for (const a of actions) {
        grid.appendChild(makeTile({ icon: a.icon, label: a.label, onClick: a.run }));
      }
      box.appendChild(grid);
      return box;
    },
  },
  {
    id: 'keepAwake',
    label: '屏幕常亮',
    render: () => {
      const box = document.createElement('div');
      box.className = 'widget';
      const row = document.createElement('div');
      row.className = 'checkin-row';
      const meta = document.createElement('div');
      meta.className = 'checkin-meta';
      const ic = document.createElement('span');
      ic.className = state.keepAwake ? 'row-ic accent' : 'row-ic';
      ic.innerHTML = ICON.coffee;
      const label = document.createElement('span');
      label.textContent = state.keepAwake ? '屏幕常亮中' : '保持屏幕常亮';
      meta.appendChild(ic);
      meta.appendChild(label);
      const sw = document.createElement('button');
      sw.type = 'button';
      sw.className = state.keepAwake ? 'switch on' : 'switch';
      sw.onclick = async () => {
        const res = await api.toggleKeepAwake();
        state.keepAwake = Boolean(res && res.keepAwake);
        renderWidgets();
      };
      row.appendChild(meta);
      row.appendChild(sw);
      box.appendChild(row);
      return box;
    },
  },
];

const ALL_CUSTOMIZE_CHIPS = [
  { id: 'clipboard', label: '最新剪贴板' },
  { id: 'shelf', label: '文件暂存架' },
  { id: 'windowControl', label: '窗口管控' },
  { id: 'dropZone', label: '拖拽投递' },
  { id: 'quickCheckin', label: '快捷打卡' },
  { id: 'quickActions', label: '快捷入口' },
  { id: 'keepAwake', label: '屏幕常亮' },
];

function scheduleDim() {
  if (dimTimer) clearTimeout(dimTimer);
  earPill.classList.remove('dimmed');
  dimTimer = setTimeout(() => {
    if (state.mode === 'collapsed') earPill.classList.add('dimmed');
  }, 3000);
}

function updateScrollFade() {
  const hasMore =
    state.mode === 'panel' &&
    widgetsBody.scrollHeight - widgetsBody.scrollTop - widgetsBody.clientHeight > 6;
  panel.classList.toggle('has-more', hasMore);
}

function syncHeight() {
  if (state.mode !== 'panel') return;
  requestAnimationFrame(() => {
    const headerH = dragHeader.getBoundingClientRect().height;
    const custH = customizeOpen ? customizePanel.scrollHeight : 0;
    const bodyH = widgetsBody.scrollHeight;
    // +2px panel 上下边框 +20px #drawerWrap 上下 padding
    const h = Math.ceil(headerH + custH + bodyH) + 22;
    if (h > 40) api.setHeight(h);
    updateScrollFade();
  });
}

function renderCustomize() {
  widgetChips.innerHTML = '';
  const w = state.config.widgets || {};
  for (const chipDef of ALL_CUSTOMIZE_CHIPS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    const isOn = w[chipDef.id] !== false && (chipDef.id !== 'keepAwake' || w[chipDef.id] === true);
    btn.className = isOn ? 'chip on' : 'chip';
    btn.textContent = isOn ? `✓ ${chipDef.label}` : chipDef.label;
    btn.onclick = () => {
      const cur = Boolean(chipDef.id === 'keepAwake' ? w[chipDef.id] : w[chipDef.id] !== false);
      api.updateConfig({ widgets: { [chipDef.id]: !cur } });
    };
    widgetChips.appendChild(btn);
  }
  edgeLeftBtn.className = state.config.edge === 'left' ? 'on' : '';
  edgeRightBtn.className = state.config.edge !== 'left' ? 'on' : '';
  trigHoverBtn.className = state.config.triggerMode !== 'click' ? 'on' : '';
  trigClickBtn.className = state.config.triggerMode === 'click' ? 'on' : '';
  fsToggleBtn.className = state.config.hideInFullscreen !== false ? 'switch on' : 'switch';
}

function renderWidgets() {
  if (state.mode !== 'panel') return;
  widgetsBody.innerHTML = '';
  const flags = state.config.widgets || {};
  let rendered = 0;
  for (const def of DOCK_WIDGET_REGISTRY) {
    const enabled = def.id === 'keepAwake' ? Boolean(flags[def.id]) : flags[def.id] !== false;
    if (!enabled) continue;
    widgetsBody.appendChild(def.render());
    rendered += 1;
  }
  if (rendered === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-hint';
    empty.appendChild(document.createTextNode('已隐藏所有卡片 '));
    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'link-btn';
    openBtn.textContent = '自定义';
    openBtn.onclick = () => custBtn.click();
    empty.appendChild(openBtn);
    widgetsBody.appendChild(empty);
  }
  syncHeight();
}

function renderDropView() {
  dropView.innerHTML = '';
  if (state.dropDoneMsg) {
    const done = document.createElement('div');
    done.className = 'drop-done';
    done.innerHTML = ICON.check;
    const msg = document.createElement('span');
    msg.textContent = state.dropDoneMsg;
    done.appendChild(msg);
    dropView.appendChild(done);
    return;
  }
  const zones = [
    {
      target: 'shelf',
      icon: ICON.package,
      title: '放入文件暂存架',
      sub: '攒一起再拖出 / 打 ZIP',
      accent: state.dragKind === 'other',
    },
    {
      target: 'clipboard',
      icon: ICON.phone,
      title: '发到手机 / 存中转站',
      sub: '文字图片文件都行',
      accent: false,
    },
    {
      target: 'compress',
      icon: ICON.image,
      title: '图片工坊',
      sub: '压图 · 转 JPG · 拼图',
      accent: state.dragKind === 'image',
    },
    {
      target: 'media',
      icon: ICON.film,
      title: '音视频工坊',
      sub: '抽 MP3 · 压视频 · 表情包',
      accent: state.dragKind === 'video',
    },
  ];
  for (const z of zones) {
    const el = document.createElement('div');
    el.className = z.accent ? 'drop-zone accent' : 'drop-zone';
    el.innerHTML = `<span class="drop-icon">${z.icon}</span><div><div class="drop-title">${z.title}</div><div class="drop-sub">${z.sub}</div></div>`;
    el.ondragover = (e) => {
      e.preventDefault();
      el.classList.add('over');
    };
    el.ondragleave = () => el.classList.remove('over');
    el.ondrop = async (e) => {
      e.preventDefault();
      e.stopPropagation();
      el.classList.remove('over');
      const files = Array.from(e.dataTransfer?.files || []);
      if (files.length > 0) {
        const paths = files.map((f) => api.getFilePath(f)).filter(Boolean);
        if (paths.length > 0) {
          const res = await api.dropFiles(paths, z.target);
          if (res && res.ok) {
            state.dropDoneMsg =
              z.target === 'clipboard'
                ? `已存入中转站（${res.count}）`
                : z.target === 'compress'
                  ? '正在打开图片工坊…'
                  : '正在打开音视频工坊…';
            renderDropView();
            setTimeout(() => {
              state.dropDoneMsg = '';
              api.collapse({ force: false });
            }, 850);
            return;
          }
        }
      }
      const text = e.dataTransfer?.getData('text/plain')?.trim();
      if (text && z.target === 'clipboard') {
        const res = await api.dropText(text);
        if (res && res.ok) {
          state.dropDoneMsg = '已将文字发到中转站';
          renderDropView();
          setTimeout(() => {
            state.dropDoneMsg = '';
            api.collapse({ force: false });
          }, 850);
        }
      }
    };
    dropView.appendChild(el);
  }
}

function applyViewMode() {
  document.body.dataset.theme = state.theme;
  document.body.dataset.edge = state.config.edge || 'right';
  const showBadge =
    state.hasNewClip ||
    (state.pendingMeds && state.pendingMeds.length > 0) ||
    (state.shelfItems && state.shelfItems.length > 0);
  earPill.classList.toggle('has-badge', showBadge);
  pinBtn.classList.toggle('active', state.pinned);
  custBtn.classList.toggle('active', customizeOpen);
  customizePanel.classList.toggle('open', customizeOpen && state.mode === 'panel');

  if (state.mode === 'collapsed') {
    const token = ++viewToken;
    const wasOpen = drawerWrap.style.display === 'block';
    panel.classList.remove('visible');
    const finish = () => {
      if (token !== viewToken || state.mode !== 'collapsed') return;
      drawerWrap.style.display = 'none';
      earView.style.display = 'flex';
      scheduleDim();
    };
    if (wasOpen && !reduceMotion) setTimeout(finish, 110);
    else finish();
    return;
  }

  ++viewToken;
  earView.style.display = 'none';
  drawerWrap.style.display = 'block';
  void panel.offsetWidth;
  panel.classList.add('visible');

  if (state.mode === 'drop') {
    headerTitle.textContent = '松手投递到…';
    headerActions.style.display = 'none';
    widgetsBody.style.display = 'none';
    customizePanel.classList.remove('open');
    dropView.style.display = 'flex';
    renderDropView();
  } else {
    headerTitle.textContent = '懒人浮窗';
    headerActions.style.display = 'flex';
    dropView.style.display = 'none';
    widgetsBody.style.display = 'flex';
    renderCustomize();
    renderWidgets();
  }
}

// ===== Ear Interactions =====
function detectDragKind(dt) {
  const items = Array.from(dt?.items || []);
  if (!items.length) return 'other';
  const types = items.map((i) => (i.type || '').toLowerCase());
  if (types.every((t) => t.startsWith('image/'))) return 'image';
  if (types.some((t) => t.startsWith('video/'))) return 'video';
  return 'other';
}

earView.addEventListener('mouseenter', () => {
  if (dimTimer) clearTimeout(dimTimer);
  earPill.classList.remove('dimmed');
  if (state.config.triggerMode === 'click') return;
  earPill.classList.add('dwelling');
  if (hoverTimer) clearTimeout(hoverTimer);
  hoverTimer = setTimeout(() => {
    earPill.classList.remove('dwelling');
    if (!earPointerDown) api.expand({ mode: 'panel' });
  }, 250);
});
earView.addEventListener('mouseleave', () => {
  earPill.classList.remove('dwelling');
  if (hoverTimer) {
    clearTimeout(hoverTimer);
    hoverTimer = null;
  }
  scheduleDim();
});
earView.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return;
  earPointerDown = true;
  earMoved = false;
  earDownX = e.screenX;
  earDownY = e.screenY;
  if (hoverTimer) {
    clearTimeout(hoverTimer);
    hoverTimer = null;
  }
});
window.addEventListener('mousemove', (e) => {
  if (earPointerDown) {
    if (!earMoved && Math.hypot(e.screenX - earDownX, e.screenY - earDownY) > 5) {
      earMoved = true;
      document.body.classList.add('is-dragging');
      api.dragStart();
    }
    if (earMoved) queueDragMove();
  } else if (headerDragging) {
    queueDragMove();
  }
});
window.addEventListener('mouseup', () => {
  if (earPointerDown) {
    earPointerDown = false;
    if (earMoved) {
      if (dragRaf) { cancelAnimationFrame(dragRaf); dragRaf = 0; api.dragMove(); }
      document.body.classList.remove('is-dragging');
      api.dragEnd();
    } else {
      api.expand({ mode: 'panel' });
    }
  }
  if (headerDragging) {
    headerDragging = false;
    if (dragRaf) { cancelAnimationFrame(dragRaf); dragRaf = 0; api.dragMove(); }
    document.body.classList.remove('is-dragging');
    api.dragEnd();
  }
});

earView.addEventListener('dragenter', (e) => {
  if (state.config.widgets?.dropZone === false) return;
  const types = Array.from(e.dataTransfer?.types || []);
  if (!types.includes('Files') && !types.includes('text/plain')) return;
  e.preventDefault();
  if (hoverTimer) {
    clearTimeout(hoverTimer);
    hoverTimer = null;
  }
  api.expand({ mode: 'drop', dragKind: detectDragKind(e.dataTransfer) });
});
earView.addEventListener('dragover', (e) => e.preventDefault());
drawerWrap.addEventListener('dragover', (e) => e.preventDefault());
widgetsBody.addEventListener('scroll', updateScrollFade, { passive: true });
window.addEventListener('resize', updateScrollFade);

// ===== Drawer Controls =====
dragHeader.addEventListener('mousedown', (e) => {
  if (e.button !== 0 || e.target.closest('button')) return;
  headerDragging = true;
  document.body.classList.add('is-dragging');
  api.dragStart();
});
pinBtn.onclick = () => {
  state.pinned = !state.pinned;
  api.setPinned(state.pinned);
  pinBtn.classList.toggle('active', state.pinned);
};
custBtn.onclick = () => {
  customizeOpen = !customizeOpen;
  custBtn.classList.toggle('active', customizeOpen);
  customizePanel.classList.toggle('open', customizeOpen);
  renderCustomize();
  syncHeight();
};
mainBtn.onclick = () => api.openMain('reminders');
edgeLeftBtn.onclick = () => api.updateConfig({ edge: 'left' });
edgeRightBtn.onclick = () => api.updateConfig({ edge: 'right' });
trigHoverBtn.onclick = () => api.updateConfig({ triggerMode: 'hover' });
trigClickBtn.onclick = () => api.updateConfig({ triggerMode: 'click' });
fsToggleBtn.onclick = () =>
  api.updateConfig({ hideInFullscreen: state.config.hideInFullscreen === false });
hideDockBtn.onclick = () => {
  customizeOpen = false;
  api.updateConfig({ enabled: false });
};

// ===== IPC Listeners =====
api.onState((next) => {
  if (!next) return;
  Object.assign(state, next);
  applyViewMode();
});
api.onMode((m) => {
  if (!m) return;
  const nextMode = m.mode || 'collapsed';
  if (m.edge) state.config.edge = m.edge;
  if (m.pinned !== undefined) state.pinned = Boolean(m.pinned);
  if (m.dragKind) state.dragKind = m.dragKind;
  if (nextMode === state.mode && nextMode !== 'drop') {
    document.body.dataset.edge = state.config.edge || 'right';
    pinBtn.classList.toggle('active', state.pinned);
    return;
  }
  state.mode = nextMode;
  if (state.mode !== 'panel') customizeOpen = false;
  applyViewMode();
});

api.getState().then((init) => {
  if (init) Object.assign(state, init);
  applyViewMode();
});
