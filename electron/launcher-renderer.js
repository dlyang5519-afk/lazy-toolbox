const MODULES = [
  { id: 'reminders', name: '提醒中心', py: 'tixingzhongxin', ini: 'txzx' },
  { id: 'clipboard', name: '剪贴板中转', py: 'jiantiebanzhongzhuan', ini: 'jtbzz' },
  { id: 'compress', name: '图片工坊', py: 'tupiangongfang yatu jpg', ini: 'tpgf' },
  { id: 'media', name: '音视频工坊', py: 'yinshipingongfang tiyinpin gif biaoqingbao', ini: 'yspgf' },
  { id: 'software', name: '开源软件库', py: 'kaiyuanruanjianku', ini: 'kyrjk' },
];

let state = {
  tab: 'launch',
  query: '',
  clipFilter: 'all',
  apps: [],
  windows: [],
  recentFiles: [],
  clips: [],
  selectedIds: [],
  keepAwake: false,
  dimmerEnabled: false,
  desktopPeek: { active: false, count: 0 },
  selectedIndex: 0,
  items: [],
};

const elQuery = document.getElementById('query');
const elPanel = document.querySelector('.panel');
const elBody = document.getElementById('body');
const elTabLaunch = document.getElementById('tab-launch');
const elTabClip = document.getElementById('tab-clipboard');
const elTabFiles = document.getElementById('tab-files');
const elClipCount = document.getElementById('clip-count');
const elClipFilters = document.getElementById('clip-filters');
const elRefresh = document.getElementById('refresh-btn');
const elMergeBar = document.getElementById('merge-bar');
const elMergeLabel = document.getElementById('merge-label');
const elMergeClear = document.getElementById('merge-clear');
const elMergeCopy = document.getElementById('merge-copy');
const elInlineToast = document.getElementById('inline-toast');
const elFooterHints = document.getElementById('footer-hints');

let toastTimer = null;
function flashInline(msg, autoHide = false) {
  elInlineToast.textContent = msg;
  elInlineToast.classList.remove('hidden');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    elInlineToast.classList.add('hidden');
    if (autoHide) window.launcherApi.hide();
  }, autoHide ? 550 : 1800);
}

function matchPinyin(q, name, pyFull, pyIni) {
  if (!q) return true;
  return (
    (name && name.toLowerCase().includes(q)) ||
    (pyFull && pyFull.includes(q)) ||
    (pyIni && pyIni.includes(q))
  );
}

function evalMath(raw) {
  if (!raw) return null;
  let expr = raw.replace(/[×xX]/g, '*').replace(/÷/g, '/').replace(/（/g, '(').replace(/）/g, ')').replace(/\s+/g, '').replace(/=$/, '');
  if (!expr || !/[+\-*/%^]/.test(expr) || !/^[0-9+\-*/%^().]+$/.test(expr)) return null;
  let pos = 0;
  const peek = () => expr[pos];
  const parseExpr = () => {
    let left = parseTerm();
    while (peek() === '+' || peek() === '-') { const op = expr[pos++]; left = op === '+' ? left + parseTerm() : left - parseTerm(); }
    return left;
  };
  const parseTerm = () => {
    let left = parsePower();
    while (peek() === '*' || peek() === '/' || peek() === '%') {
      const op = expr[pos++]; const right = parsePower();
      if (op === '*') left *= right;
      else if (op === '/') left = right === 0 ? NaN : left / right;
      else left = right === 0 ? NaN : left % right;
    }
    return left;
  };
  const parsePower = () => {
    let base = parseUnary();
    if (peek() === '^') { pos++; base = Math.pow(base, parsePower()); }
    return base;
  };
  const parseUnary = () => {
    if (peek() === '+') { pos++; return parseUnary(); }
    if (peek() === '-') { pos++; return -parseUnary(); }
    return parsePrimary();
  };
  const parsePrimary = () => {
    if (peek() === '(') { pos++; const val = parseExpr(); if (peek() !== ')') return NaN; pos++; return val; }
    const start = pos; let seenDot = false;
    while (pos < expr.length) {
      const ch = expr[pos];
      if (ch >= '0' && ch <= '9') pos++;
      else if (ch === '.' && !seenDot) { seenDot = true; pos++; }
      else break;
    }
    return pos === start ? NaN : parseFloat(expr.slice(start, pos));
  };
  const res = parseExpr();
  if (pos !== expr.length || !Number.isFinite(res)) return null;
  return Number(res.toPrecision(12)).toString();
}

function parseQuickReminder(raw) {
  const s = raw.trim();
  if (!s) return null;
  const now = new Date();
  let target = null;
  let title = '';

  let m = s.match(/^(\d{1,3})\s*(m|min|分钟|分)后?\s+(.+)$/i);
  if (m) {
    target = new Date(now.getTime() + Number(m[1]) * 60_000);
    title = m[3].trim();
  } else if ((m = s.match(/^(\d+(?:\.\d+)?)\s*(h|hr|小时)后?\s+(.+)$/i))) {
    target = new Date(now.getTime() + Number(m[1]) * 3600_000);
    title = m[3].trim();
  } else if ((m = s.match(/^(\d{1,2})[:：](\d{2})\s+(.+)$/))) {
    const hh = Number(m[1]); const mm = Number(m[2]);
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
      target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm, 0, 0);
      if (target.getTime() <= now.getTime() - 30_000) target.setDate(target.getDate() + 1);
      title = m[3].trim();
    }
  }
  if (!target || !title) return null;
  const pad = (n) => String(n).padStart(2, '0');
  const targetDate = `${target.getFullYear()}-${pad(target.getMonth() + 1)}-${pad(target.getDate())}`;
  const time = `${pad(target.getHours())}:${pad(target.getMinutes())}`;
  const isTomorrow = target.getDate() !== now.getDate();
  return { title, targetDate, time, label: `${isTomorrow ? '明天 ' : ''}${time} ${title}` };
}

function formatRelative(ts) {
  if (!ts) return '';
  const diff = Math.max(0, Date.now() - ts);
  const sec = Math.floor(diff / 1000);
  if (sec < 60) return '刚刚';
  const min = Math.floor(sec / 60);
  if (min < 60) return min + ' 分钟前';
  const hr = Math.floor(min / 60);
  if (hr < 24) return hr + ' 小时前';
  return Math.floor(hr / 24) + ' 天前';
}

function formatBytes(n) {
  if (!n || n <= 0) return '0 B';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / (1024 * 1024)).toFixed(1) + ' MB';
}

function esc(str) {
  return String(str ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function hl(text, q) {
  const s = String(text ?? '');
  if (!q) return esc(s);
  const idx = s.toLowerCase().indexOf(q);
  if (idx < 0) return esc(s);
  return `${esc(s.slice(0, idx))}<mark>${esc(s.slice(idx, idx + q.length))}</mark>${esc(s.slice(idx + q.length))}`;
}

function setSelected(idx, { scroll = true } = {}) {
  if (!state.items.length) return;
  const next = Math.max(0, Math.min(state.items.length - 1, idx));
  if (next === state.selectedIndex && elBody.querySelector('.selected')) return;
  elBody.querySelectorAll('.selected').forEach((el) => el.classList.remove('selected'));
  state.selectedIndex = next;
  const el = elBody.querySelector(`[data-idx="${next}"]`);
  if (el) {
    el.classList.add('selected');
    if (scroll) el.scrollIntoView({ block: 'nearest' });
  }
}

function updateFooter() {
  if (state.tab === 'files') {
    elFooterHints.innerHTML = '<span><kbd>↵</kbd> 打开</span><span><kbd>Ctrl+↵</kbd> 定位</span><span>可直接拖出</span>';
  } else if (state.tab === 'clipboard') {
    elFooterHints.innerHTML = '<span><kbd>↵</kbd> 复制</span><span><kbd>⇧↵</kbd> 洗干净</span><span><kbd>空格</kbd> 多选</span>';
  } else {
    elFooterHints.innerHTML = '<span><kbd>↵</kbd> 打开</span><span><kbd>f␣</kbd> 搜文件</span><span><kbd>Tab</kbd> 切换</span>';
  }
}

function setTab(tab) {
  state.tab = ['clipboard', 'files'].includes(tab) ? tab : 'launch';
  state.selectedIndex = 0;
  elTabLaunch.classList.toggle('active', state.tab === 'launch');
  elTabClip.classList.toggle('active', state.tab === 'clipboard');
  elTabFiles.classList.toggle('active', state.tab === 'files');
  elClipFilters.classList.toggle('hidden', state.tab !== 'clipboard');
  elRefresh.style.display = state.tab === 'launch' ? 'inline-block' : 'none';
  elQuery.placeholder =
    state.tab === 'launch'
      ? '搜软件、窗口，或输入 3*7、20m 关火、喝水…'
      : state.tab === 'clipboard'
        ? '搜索剪贴板历史（300 条）…'
        : '搜索桌面/下载/最近打开的文件…';
  updateFooter();
  render();
  elQuery.focus();
}

function buildItems() {
  const rawQ = state.query.trim();
  const q = rawQ.toLowerCase();
  const items = [];

  if (state.tab === 'launch') {
    if (q.startsWith('f ')) {
      const fq = q.slice(2).trim();
      for (const f of state.recentFiles.filter((x) => matchPinyin(fq, x.name, x.pinyinFull, x.pinyinInitials)).slice(0, 25)) {
        items.push({ kind: 'file', file: f });
      }
      return items;
    }

    const calcVal = evalMath(rawQ);
    if (calcVal !== null) items.push({ kind: 'calc', value: calcVal });

    const rem = parseQuickReminder(rawQ);
    if (rem) items.push({ kind: 'quickReminder', rem });

    if (q === '喝水' || q === 'hs' || q === 'heshui' || q === 'water') {
      items.push({ kind: 'cmdWater' });
    }
    if (q === '常亮' || q === 'cl' || q === 'changliang' || q === '防息屏' || q === 'fxp' || q === 'awake') {
      items.push({ kind: 'cmdAwake' });
    }
    if (q === '贴图' || q === 'tt' || q === 'tietu' || q === 'paste') {
      items.push({ kind: 'cmdPasteFile' });
    }
    if (q === '贴屏' || q === 'tp' || q === 'tieping' || q === 'pin') {
      items.push({ kind: 'cmdPinImage' });
    }
    if (q === '救援' || q === 'jy' || q === 'jiuyuan' || q === 'rescue') {
      items.push({ kind: 'cmdRescue' });
    }
    if (q === '桌面' || q === '闪现' || q === 'zm' || q === 'sx' || q === 'peek' || q === 'desktop') {
      items.push({ kind: 'cmdDesktopPeek' });
    }
    if (q === '暗屏' || q === '护眼' || q === 'hy' || q === 'ap' || q === 'dim') {
      items.push({ kind: 'cmdDimmer' });
    }

    const wins = q
      ? state.windows.filter((w) => matchPinyin(q, `${w.title} ${w.exeName}`, w.pinyinFull, w.pinyinInitials)).slice(0, 12)
      : state.windows.slice(0, 8);
    for (const win of wins) items.push({ kind: 'window', win });

    const matchedMods = q
      ? MODULES.filter((m) => matchPinyin(q, m.name, m.py, m.ini) || m.id.includes(q))
      : MODULES;
    for (const m of matchedMods) items.push({ kind: 'module', module: m });

    let apps = state.apps;
    if (q) {
      apps = apps
        .filter((a) => matchPinyin(q, a.name, a.pinyinFull, a.pinyinInitials))
        .sort((a, b) => {
          const aS = a.name.toLowerCase().startsWith(q) || (a.pinyinInitials || '').startsWith(q) ? 1 : 0;
          const bS = b.name.toLowerCase().startsWith(q) || (b.pinyinInitials || '').startsWith(q) ? 1 : 0;
          if (bS !== aS) return bS - aS;
          return (b.usage || 0) - (a.usage || 0);
        })
        .slice(0, 35);
    } else {
      apps = apps.slice(0, 45);
    }
    for (const app of apps) items.push({ kind: 'app', app });

    if (q) {
      for (const clip of state.clips.filter((c) => (c.text && c.text.toLowerCase().includes(q)) || (c.fileName && c.fileName.toLowerCase().includes(q))).slice(0, 5)) {
        items.push({ kind: 'clip', clip });
      }
    }
  } else if (state.tab === 'clipboard') {
    let list = state.clips;
    if (state.clipFilter === 'text') list = list.filter((c) => c.kind === 'text');
    else if (state.clipFilter === 'image') list = list.filter((c) => c.kind === 'image');
    else if (state.clipFilter === 'pinned') list = list.filter((c) => c.pinned);
    if (q) {
      list = list.filter((c) => (c.text && c.text.toLowerCase().includes(q)) || (c.fileName && c.fileName.toLowerCase().includes(q)));
    }
    const pinned = list.filter((c) => c.pinned);
    const normal = list.filter((c) => !c.pinned);
    for (const clip of pinned.concat(normal).slice(0, 300)) items.push({ kind: 'clip', clip });
  } else {
    for (const file of state.recentFiles.filter((x) => matchPinyin(q, x.name, x.pinyinFull, x.pinyinInitials)).slice(0, 30)) {
      items.push({ kind: 'file', file });
    }
  }
  return items;
}

function renderClipRow(clip, idx) {
  const isSel = idx === state.selectedIndex;
  const pickOrder = state.selectedIds.indexOf(clip.id);
  const isPicked = pickOrder >= 0;
  const draggable = (clip.kind === 'image' || clip.kind === 'file') && clip.storedName;
  let thumbHtml = ''; let mainHtml = '';
  if (clip.kind === 'image' && clip.storedName) {
    thumbHtml = `<img class="clip-thumb" src="${esc(clip.thumbnail)}" alt="" loading="lazy" />`;
    mainHtml = `<div class="row-title">${esc(clip.fileName || '剪贴板图片')}</div><div class="row-meta">${formatBytes(clip.size)} · ${formatRelative(clip.createdAt)}</div>`;
  } else if (clip.kind === 'file') {
    thumbHtml = `<div class="clip-kind-icon">文件</div>`;
    mainHtml = `<div class="row-title">${esc(clip.fileName || '文件')}</div><div class="row-meta">${formatBytes(clip.size)} · ${formatRelative(clip.createdAt)}</div>`;
  } else {
    thumbHtml = `<div class="clip-kind-icon">T</div>`;
    mainHtml = `<div class="clip-preview">${esc(clip.text || '')}</div><div class="row-meta">${(clip.text || '').length} 字 · ${formatRelative(clip.createdAt)}</div>`;
  }
  const pickHtml = state.tab === 'clipboard'
    ? clip.kind === 'text'
      ? `<button type="button" class="pick-badge ${isPicked ? 'on' : ''}" data-act="pick" data-id="${esc(clip.id)}" title="多选合并">${isPicked ? pickOrder + 1 : ''}</button>`
      : `<span class="pick-spacer" aria-hidden="true"></span>`
    : '';
  return `<div class="row ${isSel ? 'selected' : ''} ${isPicked ? 'multi-picked' : ''}" data-idx="${idx}" ${draggable ? `draggable="true" data-drag-clip="${esc(clip.id)}"` : ''}>
    ${pickHtml}${thumbHtml}<div class="row-main">${mainHtml}</div>
    ${clip.pinned ? `<span class="tag pinned">置顶</span>` : ''}
    <div class="row-actions">
      ${clip.kind === 'image' ? `<button class="act-btn" data-act="pin-img" data-id="${esc(clip.id)}" type="button">贴屏</button>` : ''}
      ${clip.kind === 'text' ? `<button class="act-btn" data-act="clean" data-id="${esc(clip.id)}" type="button">洗干净</button>` : ''}
      <button class="act-btn" data-act="pin" data-id="${esc(clip.id)}" data-pinned="${clip.pinned ? '1' : '0'}" type="button">${clip.pinned ? '取消' : '置顶'}</button>
      <button class="act-btn danger" data-act="del" data-id="${esc(clip.id)}" type="button">删</button>
    </div>
  </div>`;
}

function renderFileRow(f, idx, hlQ = '') {
  const isSel = idx === state.selectedIndex;
  const iconHtml = f.icon ? `<img class="app-icon" src="${f.icon}" alt="" />` : `<div class="app-icon">文</div>`;
  return `<div class="row ${isSel ? 'selected' : ''}" data-idx="${idx}" draggable="true" data-drag-file="${esc(f.path)}">
    ${iconHtml}
    <div class="row-main">
      <div class="row-title">${hl(f.name, hlQ)}</div>
      <div class="row-meta">${esc(f.dirName)} · ${formatBytes(f.size)} · ${formatRelative(f.mtimeMs)}</div>
    </div>
  </div>`;
}

function render() {
  elClipCount.textContent = String(state.clips.length);
  state.items = buildItems();
  if (state.selectedIndex >= state.items.length) state.selectedIndex = Math.max(0, state.items.length - 1);
  const rawQ = state.query.trim().toLowerCase();
  const hlQ = state.tab === 'launch' && rawQ.startsWith('f ') ? rawQ.slice(2).trim() : rawQ;

  const showMerge = state.tab === 'clipboard' && state.selectedIds.length > 0;
  elMergeBar.classList.toggle('hidden', !showMerge);
  if (showMerge) elMergeLabel.textContent = `已选 ${state.selectedIds.length} 条文本`;

  if (state.items.length === 0) {
    elBody.innerHTML = `<div class="empty">${state.tab === 'clipboard' ? '暂无匹配的剪贴板记录' : state.tab === 'files' ? '暂无最近文件' : '没找到匹配的内容'}</div>`;
    return;
  }

  let html = '';
  if (state.tab === 'launch') {
    state.items.forEach((it, idx) => {
      const selCls = idx === state.selectedIndex ? ' selected' : '';
      if (it.kind === 'calc') {
        html += `<div class="action-card${selCls}" data-idx="${idx}"><span class="action-val">= ${esc(it.value)}</span><span class="action-hint">回车复制</span></div>`;
      } else if (it.kind === 'quickReminder') {
        html += `<div class="action-card warn${selCls}" data-idx="${idx}"><span class="action-val">${esc(it.rem.label)}</span><span class="action-hint">回车设好提醒</span></div>`;
      } else if (it.kind === 'cmdWater') {
        html += `<div class="action-card success${selCls}" data-idx="${idx}"><span class="action-val">喝水打卡 +1 杯</span><span class="action-hint">回车直接记</span></div>`;
      } else if (it.kind === 'cmdAwake') {
        html += `<div class="action-card${selCls}" data-idx="${idx}"><span class="action-val">保持屏幕常亮（当前：${state.keepAwake ? '已开启' : '关闭'}）</span><span class="action-hint">回车切换</span></div>`;
      } else if (it.kind === 'cmdPasteFile') {
        html += `<div class="action-card${selCls}" data-idx="${idx}"><span class="action-val">剪贴板贴图/文字存为文件</span><span class="action-hint">回车存入当前文件夹/桌面</span></div>`;
      } else if (it.kind === 'cmdPinImage') {
        html += `<div class="action-card${selCls}" data-idx="${idx}"><span class="action-val">剪贴板图片悬浮贴屏</span><span class="action-hint">回车置顶显示</span></div>`;
      } else if (it.kind === 'cmdRescue') {
        html += `<div class="action-card warn${selCls}" data-idx="${idx}"><span class="action-val">救援所有跑飞/屏幕外窗口</span><span class="action-hint">回车一键拉回</span></div>`;
      } else if (it.kind === 'cmdDesktopPeek') {
        const peekLabel = state.desktopPeek?.active
          ? `还原收起的 ${state.desktopPeek.count} 个窗口`
          : '桌面闪现（收起所有窗口）';
        html += `<div class="action-card${selCls}" data-idx="${idx}"><span class="action-val">${esc(peekLabel)}</span><span class="action-hint">回车切换</span></div>`;
      } else if (it.kind === 'cmdDimmer') {
        html += `<div class="action-card${selCls}" data-idx="${idx}"><span class="action-val">深夜护眼暗屏（当前：${state.dimmerEnabled ? '已开启' : '关闭'}）</span><span class="action-hint">回车切换</span></div>`;
      }
    });

    const winEntries = state.items.map((it, idx) => ({ it, idx })).filter((x) => x.it.kind === 'window');
    if (winEntries.length > 0) {
      html += `<div class="section-label">正在运行的窗口</div>`;
      for (const { it, idx } of winEntries) {
        const w = it.win;
        const iconHtml = w.icon ? `<img class="app-icon" src="${w.icon}" alt="" />` : `<div class="app-icon">窗</div>`;
        html += `<div class="row ${idx === state.selectedIndex ? 'selected' : ''}" data-idx="${idx}">
          ${iconHtml}<div class="row-main"><div class="row-title">${hl(w.title, hlQ)}</div></div>
          ${w.isTopmost ? '<span class="tag desktop">置顶</span>' : ''}
          ${w.offscreen ? '<span class="tag pinned">屏幕外</span>' : ''}
          <span class="tag win">${w.minimized ? '最小化' : '窗口'}</span>
          <div class="row-actions">
            <button class="act-btn" data-act="win-top" data-hwnd="${esc(w.hwnd)}" type="button">${w.isTopmost ? '取消置顶' : '置顶'}</button>
            <button class="act-btn" data-act="win-rescue" data-hwnd="${esc(w.hwnd)}" type="button">拉回</button>
          </div>
        </div>`;
      }
    }

    const modEntries = state.items.map((it, idx) => ({ it, idx })).filter((x) => x.it.kind === 'module');
    if (modEntries.length > 0) {
      html += `<div class="section-label">工具箱</div><div class="chips">`;
      for (const { it, idx } of modEntries) {
        html += `<button type="button" class="chip ${idx === state.selectedIndex ? 'selected' : ''}" data-idx="${idx}">${hl(it.module.name, hlQ)}</button>`;
      }
      html += `</div>`;
    }

    const appEntries = state.items.map((it, idx) => ({ it, idx })).filter((x) => x.it.kind === 'app');
    if (appEntries.length > 0) {
      html += `<div class="section-label">桌面与软件</div>`;
      for (const { it, idx } of appEntries) {
        const a = it.app;
        const iconHtml = a.icon ? `<img class="app-icon" src="${a.icon}" alt="" />` : `<div class="app-icon">${esc((a.name || '?')[0])}</div>`;
        html += `<div class="row ${idx === state.selectedIndex ? 'selected' : ''}" data-idx="${idx}">
          ${iconHtml}<div class="row-main"><div class="row-title">${hl(a.name, hlQ)}</div></div>
          <span class="tag ${a.source === 'desktop' ? 'desktop' : ''}">${a.source === 'desktop' ? '桌面' : '应用'}</span>
        </div>`;
      }
    }

    const fileEntries = state.items.map((it, idx) => ({ it, idx })).filter((x) => x.it.kind === 'file');
    if (fileEntries.length > 0) {
      html += `<div class="section-label">最近文件</div>`;
      for (const { it, idx } of fileEntries) html += renderFileRow(it.file, idx, hlQ);
    }

    const clipEntries = state.items.map((it, idx) => ({ it, idx })).filter((x) => x.it.kind === 'clip');
    if (clipEntries.length > 0) {
      html += `<div class="section-label">剪贴板匹配</div>`;
      for (const { it, idx } of clipEntries) html += renderClipRow(it.clip, idx);
    }
  } else if (state.tab === 'clipboard') {
    state.items.forEach((it, idx) => { html += renderClipRow(it.clip, idx); });
  } else {
    state.items.forEach((it, idx) => { html += renderFileRow(it.file, idx, hlQ); });
  }

  elBody.innerHTML = html;
  const activeEl = elBody.querySelector('.selected');
  if (activeEl) activeEl.scrollIntoView({ block: 'nearest' });
}

async function executeItem(idx, { clean = false, ctrl = false } = {}) {
  if (state.tab === 'clipboard' && state.selectedIds.length > 0) {
    await window.launcherApi.copyMergedClips(state.selectedIds, clean);
    state.selectedIds = [];
    return;
  }
  const it = state.items[idx];
  if (!it) return;
  if (it.kind === 'calc') {
    await window.launcherApi.copyText(it.value);
    window.launcherApi.hide();
  } else if (it.kind === 'quickReminder') {
    const res = await window.launcherApi.createQuickReminder(it.rem);
    if (res?.ok) flashInline(`已设好提醒：${it.rem.label}`, true);
  } else if (it.kind === 'cmdWater') {
    const res = await window.launcherApi.quickLogWater();
    flashInline(`已记 +1 杯（今日 ${res?.count ?? 1} 杯）`, true);
  } else if (it.kind === 'cmdAwake') {
    const res = await window.launcherApi.toggleKeepAwake();
    state.keepAwake = Boolean(res?.keepAwake);
    flashInline(state.keepAwake ? '已开启防息屏常亮' : '已恢复自动息屏', true);
  } else if (it.kind === 'cmdPasteFile') {
    await window.launcherApi.pasteToFile();
  } else if (it.kind === 'cmdPinImage') {
    await window.launcherApi.pinClipImage('');
  } else if (it.kind === 'cmdRescue') {
    const res = await window.launcherApi.rescueAll();
    flashInline(res?.count > 0 ? `已拉回 ${res.count} 个跑飞窗口` : '所有窗口都在可见范围', true);
  } else if (it.kind === 'cmdDesktopPeek') {
    const res = await window.launcherApi.toggleDesktopPeek();
    if (res?.action === 'empty') flashInline('没有可收起的窗口', true);
    else window.launcherApi.hide();
  } else if (it.kind === 'cmdDimmer') {
    const res = await window.launcherApi.toggleDimmer();
    state.dimmerEnabled = Boolean(res?.enabled);
    flashInline(state.dimmerEnabled ? '已开启深夜护眼暗屏' : '已关闭护眼暗屏', true);
  } else if (it.kind === 'window') {
    await window.launcherApi.focusWindow(it.win.hwnd);
  } else if (it.kind === 'module') {
    await window.launcherApi.openModule(it.module.id);
  } else if (it.kind === 'app') {
    await window.launcherApi.launchApp(it.app.path);
  } else if (it.kind === 'file') {
    await window.launcherApi.openRecentFile(it.file.path, ctrl);
  } else if (it.kind === 'clip') {
    await window.launcherApi.copyClip(it.clip.id, clean);
  }
}

elQuery.addEventListener('input', () => { state.query = elQuery.value; state.selectedIndex = 0; render(); });
elTabLaunch.addEventListener('click', () => setTab('launch'));
elTabClip.addEventListener('click', () => setTab('clipboard'));
elTabFiles.addEventListener('click', () => setTab('files'));

elMergeClear.addEventListener('click', () => { state.selectedIds = []; render(); elQuery.focus(); });
elMergeCopy.addEventListener('click', async () => {
  if (state.selectedIds.length === 0) return;
  await window.launcherApi.copyMergedClips(state.selectedIds, false);
  state.selectedIds = [];
});

elClipFilters.addEventListener('click', (e) => {
  const btn = e.target.closest('.pill');
  if (!btn) return;
  state.clipFilter = btn.dataset.filter;
  state.selectedIndex = 0;
  for (const p of elClipFilters.querySelectorAll('.pill')) p.classList.toggle('active', p === btn);
  render(); elQuery.focus();
});

elBody.addEventListener('dragstart', (e) => {
  const fileEl = e.target.closest('[data-drag-file]');
  if (fileEl) {
    e.preventDefault();
    window.launcherApi.startFileDrag(fileEl.dataset.dragFile);
    return;
  }
  const clipEl = e.target.closest('[data-drag-clip]');
  if (clipEl) {
    e.preventDefault();
    window.launcherApi.startClipDrag(clipEl.dataset.dragClip);
  }
});

elBody.addEventListener('mousemove', (e) => {
  const row = e.target.closest('[data-idx]');
  if (!row) return;
  const idx = Number(row.dataset.idx);
  if (idx !== state.selectedIndex) setSelected(idx, { scroll: false });
});

elBody.addEventListener('click', async (e) => {
  const actBtn = e.target.closest('[data-act]');
  if (actBtn) {
    e.stopPropagation();
    const id = actBtn.dataset.id; const act = actBtn.dataset.act;
    if (act === 'pick') {
      const pos = state.selectedIds.indexOf(id);
      if (pos >= 0) state.selectedIds.splice(pos, 1);
      else state.selectedIds.push(id);
      render();
      elQuery.focus();
    } else if (act === 'pin-img') {
      await window.launcherApi.pinClipImage(id);
    } else if (act === 'win-top') {
      const hwnd = actBtn.dataset.hwnd;
      const res = await window.launcherApi.toggleTopmost(hwnd);
      if (res?.ok) {
        state.windows = state.windows.map((w) => (w.hwnd === hwnd ? { ...w, isTopmost: res.topmost } : w));
        render();
        flashInline(res.topmost ? '已置顶窗口' : '已取消置顶');
      }
    } else if (act === 'win-rescue') {
      await window.launcherApi.rescueWindow(actBtn.dataset.hwnd);
    } else if (act === 'clean') {
      await window.launcherApi.copyClip(id, true);
    } else if (act === 'pin') {
      const updated = await window.launcherApi.togglePinClip(id, actBtn.dataset.pinned !== '1');
      if (Array.isArray(updated)) state.clips = updated;
      render();
    } else if (act === 'del') {
      state.selectedIds = state.selectedIds.filter((x) => x !== id);
      const updated = await window.launcherApi.deleteClip(id);
      if (Array.isArray(updated)) state.clips = updated;
      render();
    }
    return;
  }
  const row = e.target.closest('[data-idx]');
  if (!row) return;
  const idx = Number(row.dataset.idx);
  state.selectedIndex = idx;
  await executeItem(idx, { clean: e.shiftKey, ctrl: e.ctrlKey || e.metaKey });
});

elRefresh.addEventListener('click', async () => {
  elRefresh.textContent = '扫描中…';
  try {
    const apps = await window.launcherApi.refreshApps();
    if (Array.isArray(apps)) state.apps = apps;
    render();
  } finally {
    elRefresh.textContent = '刷新应用';
  }
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    if (state.selectedIds.length > 0) { state.selectedIds = []; render(); }
    else window.launcherApi.hide();
  } else if (e.key === 'Tab') {
    e.preventDefault();
    const order = ['launch', 'clipboard', 'files'];
    const next = order[(order.indexOf(state.tab) + (e.shiftKey ? 2 : 1)) % order.length];
    setTab(next);
  } else if (e.key === ' ' && state.tab === 'clipboard' && state.query.trim() === '') {
    const it = state.items[state.selectedIndex];
    if (it?.kind === 'clip' && it.clip.kind === 'text') {
      e.preventDefault();
      const pos = state.selectedIds.indexOf(it.clip.id);
      if (pos >= 0) state.selectedIds.splice(pos, 1);
      else state.selectedIds.push(it.clip.id);
      render();
    }
  } else if (e.key === 'ArrowDown') {
    e.preventDefault();
    if (state.items.length > 0) setSelected((state.selectedIndex + 1) % state.items.length);
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    if (state.items.length > 0) setSelected((state.selectedIndex - 1 + state.items.length) % state.items.length);
  } else if (e.key === 'PageDown') {
    e.preventDefault();
    if (state.items.length > 0) setSelected(state.selectedIndex + 5);
  } else if (e.key === 'PageUp') {
    e.preventDefault();
    if (state.items.length > 0) setSelected(state.selectedIndex - 5);
  } else if (e.key === 'Enter') {
    e.preventDefault();
    executeItem(state.selectedIndex, { clean: e.shiftKey, ctrl: e.ctrlKey || e.metaKey });
  }
});

window.launcherApi.onOpen((payload) => {
  document.documentElement.setAttribute('data-theme', payload.isDark ? 'dark' : 'light');
  if (Array.isArray(payload.apps)) state.apps = payload.apps;
  if (Array.isArray(payload.clips)) state.clips = payload.clips;
  state.keepAwake = Boolean(payload.keepAwake);
  state.dimmerEnabled = Boolean(payload.dimmerEnabled);
  state.desktopPeek = payload.desktopPeek || { active: false, count: 0 };
  state.selectedIds = [];
  state.query = '';
  elQuery.value = '';
  setTab(payload.tab);
  if (elPanel) {
    elPanel.classList.remove('enter');
    void elPanel.offsetWidth;
    elPanel.classList.add('enter');
  }
  requestAnimationFrame(() => elQuery.focus());
});

window.launcherApi.onDataUpdate((payload) => {
  if (Array.isArray(payload.apps)) state.apps = payload.apps;
  if (Array.isArray(payload.windows)) state.windows = payload.windows;
  if (Array.isArray(payload.recentFiles)) state.recentFiles = payload.recentFiles;
  if (Array.isArray(payload.clips)) state.clips = payload.clips;
  render();
});
