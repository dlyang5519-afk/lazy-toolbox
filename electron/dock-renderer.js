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
          ic.textContent = clip.kind === 'file' ? '📄' : '📋';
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
          pinImgBtn.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="17" x2="12" y2="22"/><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z"/></svg>';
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
      wMeta.textContent = `💧 今日喝水 ${state.waterToday} / ${state.waterGoal}`;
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
        const mSpan = document.createElement('span');
        mSpan.textContent = `💊 ${nextMed.title} ${nextMed.time}`;
        mMeta.appendChild(mSpan);
        const mBtn = document.createElement('button');
        mBtn.type = 'button';
        mBtn.className = 'mini-btn';
        mBtn.textContent = '已吃';
        mBtn.onclick = () => api.checkinReminder(nextMed.reminderId, nextMed.slotKey);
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
        const nm = document.createElement('span');
        nm.className = 'shelf-name';
        nm.textContent = `${it.isDir ? '[文件夹] ' : ''}${it.name}`;
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'shelf-del';
        del.textContent = '×';
        del.onclick = (e) => { e.stopPropagation(); api.shelfRemove(it.id); };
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

      const grid = document.createElement('div');
      grid.className = 'win-grid';

      const topBtn = document.createElement('button');
      topBtn.type = 'button';
      topBtn.className = aw?.isTopmost ? 'action-pill on' : 'action-pill';
      topBtn.textContent = aw?.isTopmost ? '已置顶' : '置顶';
      topBtn.onclick = () => api.windowTopmost();

      const opBtn = document.createElement('button');
      opBtn.type = 'button';
      const op = Number(aw?.opacity) || 100;
      opBtn.className = op < 95 ? 'action-pill on' : 'action-pill';
      opBtn.textContent = op < 95 ? `透 ${op}%` : '透明度';
      opBtn.onclick = () => api.windowOpacity();

      const rescueBtn = document.createElement('button');
      rescueBtn.type = 'button';
      rescueBtn.className = 'action-pill';
      rescueBtn.textContent = '拉回跑飞';
      rescueBtn.onclick = () => api.windowRescue();

      grid.appendChild(topBtn);
      grid.appendChild(opBtn);
      grid.appendChild(rescueBtn);
      box.appendChild(grid);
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
        { label: '秒开面板', run: () => api.openLauncher('launch') },
        { label: '剪贴历史', run: () => api.openLauncher('clipboard') },
        { label: '贴图存桌', run: () => api.pasteToFile() },
        { label: '图片贴屏', run: () => api.pinImage('') },
        { label: '主窗口', run: () => api.openMain('reminders') },
        { label: '最近文件', run: () => api.openLauncher('files') },
      ];
      for (const a of actions) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'action-pill';
        btn.textContent = a.label;
        btn.onclick = a.run;
        grid.appendChild(btn);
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
      const label = document.createElement('span');
      label.textContent = state.keepAwake ? '☕ 屏幕常亮中' : '☕ 保持屏幕常亮';
      const sw = document.createElement('button');
      sw.type = 'button';
      sw.className = state.keepAwake ? 'switch on' : 'switch';
      sw.onclick = async () => {
        const res = await api.toggleKeepAwake();
        state.keepAwake = Boolean(res && res.keepAwake);
        renderWidgets();
      };
      row.appendChild(label);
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

function syncHeight() {
  if (state.mode !== 'panel') return;
  requestAnimationFrame(() => {
    const h = Math.ceil(panel.getBoundingClientRect().height) + 20;
    if (h > 40) api.setHeight(h);
  });
}

function renderCustomize() {
  widgetChips.innerHTML = '';
  const w = state.config.widgets || {};
  for (const chipDef of ALL_CUSTOMIZE_CHIPS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = w[chipDef.id] !== false && (chipDef.id !== 'keepAwake' || w[chipDef.id] === true) ? 'chip on' : 'chip';
    btn.textContent = chipDef.label;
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
    empty.textContent = '已隐藏所有卡片，点右上角 ⚙ 开启';
    widgetsBody.appendChild(empty);
  }
  syncHeight();
}

function renderDropView() {
  dropView.innerHTML = '';
  if (state.dropDoneMsg) {
    const done = document.createElement('div');
    done.className = 'drop-done';
    done.textContent = state.dropDoneMsg;
    dropView.appendChild(done);
    return;
  }
  const zones = [
    {
      target: 'shelf',
      icon: '📦',
      title: '放入文件暂存架',
      sub: '多处收集后可一起拖出或打 ZIP',
      accent: state.dragKind === 'other',
    },
    {
      target: 'clipboard',
      icon: '📲',
      title: '发到手机 / 存中转站',
      sub: '文字、图片、任意文件直接同步',
      accent: false,
    },
    {
      target: 'compress',
      icon: '🖼️',
      title: '图片工坊（压图 / 转JPG）',
      sub: '直接带图打开压缩与拼长图',
      accent: state.dragKind === 'image',
    },
    {
      target: 'media',
      icon: '🎬',
      title: '音视频工坊（抽音频 / 瘦身）',
      sub: '提取 MP3、压小视频或做表情包',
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
                ? `✓ 已存入中转站（${res.count}）`
                : z.target === 'compress'
                  ? '✓ 正在打开图片工坊…'
                  : '✓ 正在打开音视频工坊…';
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
          state.dropDoneMsg = '✓ 已将文字发到中转站';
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
    panel.classList.remove('visible');
    drawerWrap.style.display = 'none';
    earView.style.display = 'flex';
    scheduleDim();
    return;
  }

  earView.style.display = 'none';
  drawerWrap.style.display = 'block';
  requestAnimationFrame(() => panel.classList.add('visible'));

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
      api.dragStart();
    }
    if (earMoved) api.dragMove();
  } else if (headerDragging) {
    api.dragMove();
  }
});
window.addEventListener('mouseup', () => {
  if (earPointerDown) {
    earPointerDown = false;
    if (earMoved) {
      api.dragEnd();
    } else {
      api.expand({ mode: 'panel' });
    }
  }
  if (headerDragging) {
    headerDragging = false;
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

// ===== Drawer Controls =====
dragHeader.addEventListener('mousedown', (e) => {
  if (e.button !== 0 || e.target.closest('button')) return;
  headerDragging = true;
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
  state.mode = m.mode || 'collapsed';
  if (m.edge) state.config.edge = m.edge;
  if (m.pinned !== undefined) state.pinned = Boolean(m.pinned);
  if (m.dragKind) state.dragKind = m.dragKind;
  if (state.mode !== 'panel') customizeOpen = false;
  applyViewMode();
});

api.getState().then((init) => {
  if (init) Object.assign(state, init);
  applyViewMode();
});
