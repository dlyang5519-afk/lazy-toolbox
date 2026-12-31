const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { cleanUrl } = require('../../server/clipboard.cjs');

const RESERVED_WIN_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const CLIP_STAGE_DIR_NAME = '.clip-stage';
const CLIP_STAGE_MAX_AGE_MS = 30 * 60 * 1000;
const CLIP_STAGE_MAX_DIRS = 10;

function sanitizeClipboardFileName(rawName, fallback = 'file') {
  const base = path.basename(String(rawName || '').replace(/\\/g, '/'));
  let cleaned = base.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/g, '').trim();
  if (!cleaned) cleaned = fallback;
  const ext = path.extname(cleaned);
  let stem = ext ? cleaned.slice(0, -ext.length) : cleaned;
  if (!stem || RESERVED_WIN_NAMES.test(stem)) {
    stem = `${stem || fallback}_file`;
  }
  const maxStemLen = Math.max(1, 120 - ext.length);
  if (stem.length > maxStemLen) {
    stem = stem.slice(0, maxStemLen).replace(/[. ]+$/g, '');
  }
  return `${stem}${ext}`;
}

function buildDropFilesBuffer(filePaths) {
  const valid = (Array.isArray(filePaths) ? filePaths : [])
    .filter((p) => typeof p === 'string' && p.trim())
    .map((p) => path.resolve(p));
  if (valid.length === 0) return null;
  const header = Buffer.alloc(20);
  header.writeUInt32LE(20, 0); // pFiles
  header.writeUInt32LE(1, 16); // fWide = TRUE (UTF-16LE)
  return Buffer.concat([header, Buffer.from(valid.join('\0') + '\0\0', 'utf16le')]);
}

let stageSequence = 0;
async function prepareNamedClipboardFile(srcPath, originalFileName, uploadsDir) {
  if (!srcPath) return null;
  const job = ++stageSequence;
  const src = path.resolve(srcPath);
  const name = sanitizeClipboardFileName(originalFileName || path.basename(src));
  const root = path.join(uploadsDir ? path.resolve(uploadsDir) : path.dirname(src), CLIP_STAGE_DIR_NAME);
  await fs.promises.mkdir(root, {recursive:true});
  const slot = await fs.promises.mkdtemp(path.join(root, 'clip-'));
  const target = path.join(slot, name);
  try {
    await fs.promises.link(src,target);
  } catch {
    await fs.promises.copyFile(src,target,fs.constants.COPYFILE_EXCL);
  }
  if (job !== stageSequence) return target;
  // Never prune the file being handed to Explorer, even with equal timestamps.
  const dirs = await fs.promises.readdir(root, {withFileTypes:true});
  const entries = await Promise.all(dirs.filter(d => d.isDirectory() && d.name !== path.basename(slot))
    .map(async d => {
      const file = path.join(root,d.name);
      return { file, time: (await fs.promises.stat(file).catch(() => null))?.mtimeMs || 0 };
    }));
  entries.sort((a,b) => b.time - a.time);
  for (const [i,entry] of entries.entries()) {
    if (job !== stageSequence) break;
    if (i >= CLIP_STAGE_MAX_DIRS-1 || Date.now()-entry.time > CLIP_STAGE_MAX_AGE_MS)
      await fs.promises.rm(entry.file,{recursive:true,force:true}).catch(() => {});
  }
  return target;
}

let clipWin32Api;
function getClipboardWin32() {
  if (process.platform !== 'win32') return null;
  if (clipWin32Api !== undefined) return clipWin32Api;
  try {
    const koffi = require('koffi');
    const kernel32 = koffi.load('kernel32.dll');
    const user32 = koffi.load('user32.dll');
    clipWin32Api = {
      GlobalAlloc: kernel32.func('void *__stdcall GlobalAlloc(uint32_t uFlags, size_t dwBytes)'),
      GlobalLock: kernel32.func('void *__stdcall GlobalLock(void *hMem)'),
      GlobalUnlock: kernel32.func('bool __stdcall GlobalUnlock(void *hMem)'),
      GlobalFree: kernel32.func('void *__stdcall GlobalFree(void *hMem)'),
      RtlMoveMemory: kernel32.func('void __stdcall RtlMoveMemory(void *dst, const uint8_t *src, size_t len)'),
      AddListener: user32.func('int __stdcall AddClipboardFormatListener(void *hwnd)'),
      RemoveListener: user32.func('int __stdcall RemoveClipboardFormatListener(void *hwnd)'),
      OpenClipboard: user32.func('bool __stdcall OpenClipboard(void *hWndNewOwner)'),
      EmptyClipboard: user32.func('bool __stdcall EmptyClipboard()'),
      SetClipboardData: user32.func('void *__stdcall SetClipboardData(uint32_t uFormat, void *hMem)'),
      CloseClipboard: user32.func('bool __stdcall CloseClipboard()'),
    };
  } catch {
    clipWin32Api = null;
  }
  return clipWin32Api;
}

async function writeFilePathsToClipboard(filePaths, owner, valid, win32 = getClipboardWin32()) {
  if (!win32) return false;
  const dropBuf = buildDropFilesBuffer(filePaths);
  if (!dropBuf) return false;

  const GMEM_MOVEABLE_ZEROINIT = 0x0042;
  const CF_HDROP = 15;
  const hMem = win32.GlobalAlloc(GMEM_MOVEABLE_ZEROINIT, dropBuf.length);
  if (!hMem) return false;

  let transferred = false;
  try {
    const ptr = win32.GlobalLock(hMem);
    if (!ptr) return false;
    try { win32.RtlMoveMemory(ptr, dropBuf, dropBuf.length); }
    finally { win32.GlobalUnlock(hMem); }

    for (let i = 0; i < 3 && valid(); i++) {
      if (win32.OpenClipboard(owner)) {
        try {
          if (valid() && win32.EmptyClipboard())
            transferred = !!win32.SetClipboardData(CF_HDROP, hMem);
          return transferred;
        } finally { win32.CloseClipboard(); }
      }
      if (i < 2) await new Promise(resolve => setTimeout(resolve, 20));
    }
  } catch { return transferred; }
  finally { if (!transferred) win32.GlobalFree(hMem); }
  return false;
}

function cleanClipText(raw) {
  let text = String(raw ?? '').replace(/\r\n/g, '\n');
  const lines = text.split('\n').map((l) => l.replace(/[ \t]+$/g, ''));
  text = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (/^https?:\/\/\S+$/i.test(text)) {
    try {
      text = cleanUrl(text);
    } catch {
      // keep raw URL
    }
  }
  return text;
}

function windowsSequence() {
  if (process.platform !== 'win32') return () => 0;
  try {
    return require('koffi').load('user32.dll').func('uint32_t __stdcall GetClipboardSequenceNumber()');
  } catch { return () => 0; }
}

function nativeHandle(win) {
  const bytes = win.getNativeWindowHandle();
  return bytes.length === 8 ? bytes.readBigUInt64LE() : BigInt(bytes.readUInt32LE());
}
// A tray-only instance needs an HWND, but no hidden renderer.
function subscribeClipboard(app, BrowserWindow, notify, BaseWindow, api = getClipboardWin32()) {
  if (!api) return;
  const message = 0x031d;
  let win, owned, timer;
  function bind(candidate) {
    if (candidate.isDestroyed() || !candidate.hookWindowMessage) return false;
    try {
      candidate.hookWindowMessage(message, notify);
      if (api.AddListener(nativeHandle(candidate))) {
        win = candidate;
        win.once('closed', attach);
        clearInterval(timer);
        timer = null;
        return true;
      }
    } catch { /* older runtime */ }
    try { candidate.unhookWindowMessage(message); } catch {}
    return false;
  }
  function attach() {
    if (win && !win.isDestroyed()) return;
    win = owned = null;
    if (BrowserWindow.getAllWindows().some(bind)) return;
    if (BaseWindow) {
      try {
        const candidate = new BaseWindow({show:false, focusable:false, skipTaskbar:true});
        if (bind(candidate)) { owned = candidate; return; }
        candidate.destroy();
      } catch { /* sequence polling below */ }
    }
    timer ||= setInterval(notify, 900);
  }
  attach();
  app.on('browser-window-created', attach);
  function stop() {
    app.removeListener('browser-window-created', attach);
    clearInterval(timer);
    if (!win || win.isDestroyed()) return;
    win.removeListener('closed', attach);
    try { api.RemoveListener(nativeHandle(win)); } catch {}
    try { win.unhookWindowMessage(message); } catch {}
    owned?.destroy();
    win = owned = null;
  }
  stop.owner = () => win;
  return stop;
}

function createClipboardSync({ clipboard, nativeImage, getServerHandle, isQuitting, subscribe, getWindow,
  getSequence = windowsSequence() }) {
  let sequence = 0, lastText = '', lastImage = '', generation = 0;
  let unsubscribe, retry, retrySequence, attempts = 0, pending, reading = false, again = false;
  function serial() {
    try { return getSequence() || 0; } catch { return 0; }
  }
  function signature() {
    if (!clipboard.availableFormats().some(f => /image|png|bitmap|dib/i.test(f))) return '';
    let buf = clipboard.readBuffer('PNG');
    if (!buf?.length) buf = clipboard.readBuffer('CF_DIB');
    if (!buf?.length) buf = clipboard.readImage().toBitmap();
    return buf?.length ? crypto.createHash('sha256').update(buf).digest('hex') : '';
  }
  function seedBaseline() {
    sequence = serial();
    lastText = lastImage = '';
    if (sequence) return;
    try {
      lastText = clipboard.readText().trim();
      if (!lastText) lastImage = signature();
    } catch { /* transient lock */ }
  }
  function writeText(text) {
    generation++;
    const value = String(text ?? '');
    clipboard.writeText(value);
    lastText = value.trim();
    lastImage = '';
    sequence = serial();
  }
  function writeImage(image) {
    if (!image || image.isEmpty()) return false;
    generation++;
    clipboard.writeImage(image);
    seedBaseline();
    return true;
  }
  async function copyClip(clip, clean = false, shell) {
    if (!clip) return false;
    if (clip.kind === 'text') {
      writeText(clean ? cleanClipText(clip.text) : clip.text);
      return true;
    }
    if (!clip.storedName) return false;
    const dir = getServerHandle().getUploadsDir();
    const file = path.join(dir,path.basename(clip.storedName));
    const ticket = ++generation, before = serial();
    const valid = () => ticket === generation && !isQuitting() && serial() === before;
    try {
      if (clip.kind === 'image') {
        const buf = await fs.promises.readFile(file);
        return valid() && writeImage(nativeImage.createFromBuffer(buf));
      }
      const staged = await prepareNamedClipboardFile(file,clip.fileName,dir);
      const win = getWindow?.() || unsubscribe?.owner?.();
      if (!win || win.isDestroyed() || !valid()) return false;
      const ok = await writeFilePathsToClipboard([staged], nativeHandle(win), () => !win.isDestroyed() && valid());
      if (ok) seedBaseline();
      else if (valid()) shell?.showItemInFolder(file);
      return ok;
    } catch (err) {
      console.warn('[clipboard-sync] write failed:', err.message);
      return false;
    }
  }
  async function read() {
    pending = null;
    if (!unsubscribe || isQuitting()) return;
    if (reading) { again = true; return; }
    const handle = getServerHandle();
    const next = serial();
    if (!handle || (next && sequence === next)) return;
    if (retrySequence !== next) {
      retrySequence = next;
      attempts = 0;
      clearTimeout(retry);
    }
    const ticket = generation;
    reading = true;
    try {
      const text = (clipboard.readText() || '').trim();
      let sig = '';
      if (next && next !== serial()) { again = true; return; }
      if (text) {
        if (text !== lastText && text.length <= 100000) await handle.ingestDesktopText(text);
      } else if (clipboard.availableFormats().some(f => /image|png|bitmap|dib/i.test(f))) {
        sig = next ? '' : signature();
        if (next || sig !== lastImage) {
          let png;
          try { png = clipboard.readBuffer('PNG'); } catch { /* native image below */ }
          if (!(png?.length >= 8) || png.readUInt32BE(0) !== 0x89504e47 || png.readUInt32BE(4) !== 0x0d0a1a0a) {
            const img = clipboard.readImage();
            if (img.isEmpty()) throw Error('pending image');
            png = img.toPNG();
          }
          if (next && next !== serial()) { again = true; return; }
          if (png.length && png.length <= 15 * 1024 * 1024) await handle.ingestDesktopImage(png);
        }
      } else if (next && !clipboard.availableFormats().length && attempts < 2) {
        throw Error('pending clipboard');
      }
      if (ticket !== generation) return;
      sequence = next;
      lastText = text;
      lastImage = sig;
      attempts = 0;
    } catch {
      if (unsubscribe && ticket === generation && attempts < 6) {
        clearTimeout(retry);
        retry = setTimeout(refresh, 40 * 2 ** attempts++);
      }
    } finally {
      reading = false;
      if (again) { again = false; refresh(); }
    }
  }
  function refresh() {
    if (!unsubscribe || pending) return;
    pending = setImmediate(read);
  }
  function stop() {
    generation++;
    unsubscribe?.();
    unsubscribe = null;
    clearTimeout(retry);
    attempts = 0;
    clearImmediate(pending);
    pending = null;
    lastText = lastImage = '';
  }
  function setEnabled(value) {
    if (value === false) {
      if (unsubscribe) stop();
      return;
    }
    if (unsubscribe) return;
    unsubscribe = subscribe?.(refresh);
    if (!unsubscribe) {
      const timer = setInterval(read,900);
      unsubscribe = () => clearInterval(timer);
    }
    seedBaseline();
  }
  return {
    start:setEnabled, stop, setEnabled, seedBaseline, refresh, copyClip, writeText, writeImage,
    ignoreNextText(text) { if (typeof text === 'string') lastText = text.trim(); },
    handleExternalClipAdded(clip, meta) {
      if (unsubscribe && !isQuitting() && meta?.source !== 'pc-auto' && !meta?.isLocal)
        return copyClip(clip);
    },
    cleanClipText,
  };
}

module.exports = {
  createClipboardSync, subscribeClipboard, cleanClipText, sanitizeClipboardFileName,
  buildDropFilesBuffer, prepareNamedClipboardFile, writeFilePathsToClipboard,
};
