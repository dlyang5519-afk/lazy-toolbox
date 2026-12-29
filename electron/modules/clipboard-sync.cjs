const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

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
  header.writeInt32LE(0, 4);   // pt.x
  header.writeInt32LE(0, 8);   // pt.y
  header.writeUInt32LE(0, 12); // fNC
  header.writeUInt32LE(1, 16); // fWide = TRUE (UTF-16LE)
  const parts = [header];
  for (const p of valid) {
    parts.push(Buffer.from(`${p}\0`, 'utf16le'));
  }
  parts.push(Buffer.from('\0', 'utf16le'));
  return Buffer.concat(parts);
}

function pruneStageDirs(stageRoot) {
  try {
    if (!fs.existsSync(stageRoot)) return;
    const now = Date.now();
    const entries = fs
      .readdirSync(stageRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => {
        const full = path.join(stageRoot, d.name);
        let mtime = 0;
        try { mtime = fs.statSync(full).mtimeMs; } catch { mtime = 0; }
        return { full, mtime };
      })
      .sort((a, b) => b.mtime - a.mtime);

    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (i >= CLIP_STAGE_MAX_DIRS || (e.mtime > 0 && now - e.mtime > CLIP_STAGE_MAX_AGE_MS)) {
        try { fs.rmSync(e.full, { recursive: true, force: true }); } catch { /* ignore locked */ }
      }
    }
  } catch {
    // ignore
  }
}

function prepareNamedClipboardFile(srcPath, originalFileName, uploadsDir) {
  if (!srcPath || !fs.existsSync(srcPath)) return null;
  const resolvedSrc = path.resolve(srcPath);
  const safeName = sanitizeClipboardFileName(originalFileName || path.basename(resolvedSrc), 'file');
  const baseDir = uploadsDir ? path.resolve(uploadsDir) : path.dirname(resolvedSrc);
  const stageRoot = path.join(baseDir, CLIP_STAGE_DIR_NAME);
  fs.mkdirSync(stageRoot, { recursive: true });
  const slotDir = path.join(stageRoot, `${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`);
  fs.mkdirSync(slotDir, { recursive: true });
  const targetPath = path.join(slotDir, safeName);
  try {
    fs.linkSync(resolvedSrc, targetPath);
  } catch {
    fs.copyFileSync(resolvedSrc, targetPath);
  }
  pruneStageDirs(stageRoot);
  return targetPath;
}

let clipWin32Api = null;
let clipWin32Attempted = false;
function getClipboardWin32() {
  if (process.platform !== 'win32') return null;
  if (clipWin32Attempted) return clipWin32Api;
  clipWin32Attempted = true;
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

function writeFilePathsToClipboard(filePaths) {
  const win32 = getClipboardWin32();
  if (!win32) return false;
  const dropBuf = buildDropFilesBuffer(filePaths);
  if (!dropBuf) return false;

  const GMEM_MOVEABLE_ZEROINIT = 0x0042;
  const CF_HDROP = 15;
  const hMem = win32.GlobalAlloc(GMEM_MOVEABLE_ZEROINIT, dropBuf.length);
  if (!hMem) return false;

  const ptr = win32.GlobalLock(hMem);
  if (!ptr) {
    win32.GlobalFree(hMem);
    return false;
  }
  try {
    win32.RtlMoveMemory(ptr, dropBuf, dropBuf.length);
  } catch {
    win32.GlobalUnlock(hMem);
    win32.GlobalFree(hMem);
    return false;
  }
  win32.GlobalUnlock(hMem);

  let opened = false;
  for (let i = 0; i < 3; i++) {
    if (win32.OpenClipboard(null)) {
      opened = true;
      break;
    }
    if (i < 2) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  if (!opened) {
    win32.GlobalFree(hMem);
    return false;
  }

  let transferred = false;
  try {
    win32.EmptyClipboard();
    const res = win32.SetClipboardData(CF_HDROP, hMem);
    if (res) {
      transferred = true; // Ownership now belongs to Windows; never GlobalFree(hMem).
    }
  } finally {
    win32.CloseClipboard();
  }
  if (!transferred) {
    win32.GlobalFree(hMem);
  }
  return transferred;
}

function computeBufferSampleSig(buf) {
  if (!buf || !buf.length) return '';
  const hash = crypto.createHash('sha1');
  hash.update(String(buf.length));
  const chunk = 4096;
  if (buf.length <= chunk * 3) {
    hash.update(buf);
  } else {
    hash.update(buf.subarray(0, chunk));
    const mid = Math.floor(buf.length / 2 - chunk / 2);
    hash.update(buf.subarray(mid, mid + chunk));
    hash.update(buf.subarray(buf.length - chunk));
  }
  return hash.digest('hex');
}

function cleanClipText(raw) {
  let text = String(raw ?? '').replace(/\r\n/g, '\n');
  const lines = text.split('\n').map((l) => l.replace(/[ \t]+$/g, ''));
  text = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (/^https?:\/\/\S+$/i.test(text)) {
    try {
      const u = new URL(text);
      const dropKeys = [
        'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
        'spm', 'spm_id_from', 'from', 'share_source', 'share_medium', 'share_plat',
        'vd_source', 'buvid', 'fbclid', 'gclid',
      ];
      for (const k of dropKeys) u.searchParams.delete(k);
      text = u.toString();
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

function createClipboardSync({ clipboard, nativeImage, getServerHandle, isQuitting, getSequence = windowsSequence() }) {
  let sequence = 0;
  const readSequence = () => {
    try { return getSequence() || 0; } catch { return 0; }
  };
  let timer = null;
  let lastObservedText = '';
  let lastObservedImgSig = '';
  let enabled = true;

  function readCurrentImageSig() {
    try {
      const formats = clipboard.availableFormats();
      if (
        !formats.some((f) => {
          const lower = f.toLowerCase();
          return (
            lower.includes('image') ||
            lower.includes('png') ||
            lower.includes('bitmap') ||
            lower.includes('dib')
          );
        })
      ) {
        return '';
      }
      let buf = clipboard.readBuffer('PNG');
      if (!buf?.length) buf = clipboard.readBuffer('CF_DIB');
      if (!buf?.length) {
        const img = clipboard.readImage();
        if (!img.isEmpty()) buf = img.toBitmap();
      }
      return computeBufferSampleSig(buf);
    } catch {
      return '';
    }
  }

  function seedBaseline() {
    try {
      sequence = readSequence();
      if (sequence) return;
      const text = (clipboard.readText() || '').trim();
      lastObservedText = text;
      lastObservedImgSig = text ? '' : readCurrentImageSig();
    } catch {
      lastObservedText = '';
      lastObservedImgSig = '';
    }
  }

  function writeText(text) {
    const val = String(text ?? '');
    lastObservedText = val.trim();
    lastObservedImgSig = '';
    clipboard.writeText(val);
    sequence = readSequence();
  }

  function writeImageFromPath(imgPath) {
    if (!imgPath || !fs.existsSync(imgPath)) return false;
    return writeImage(nativeImage.createFromPath(imgPath));
  }

  function writeImage(img) {
    if (img.isEmpty()) return false;
    lastObservedText = '';
    clipboard.writeImage(img);
    sequence = readSequence();
    lastObservedImgSig = sequence ? '' : readCurrentImageSig();
    return true;
  }

  function writeFileFromPath(srcPath, originalFileName, uploadsDir) {
    if (!srcPath || !fs.existsSync(srcPath)) return false;
    try {
      const stagedPath = prepareNamedClipboardFile(srcPath, originalFileName, uploadsDir);
      if (!stagedPath) return false;
      const ok = writeFilePathsToClipboard([stagedPath]);
      if (ok) {
        lastObservedText = '';
        lastObservedImgSig = '';
        sequence = readSequence();
      }
      return ok;
    } catch (err) {
      console.warn('[clipboard-sync] writeFileFromPath failed:', err?.message || err);
      return false;
    }
  }

  function ignoreNextText(text) {
    if (typeof text === 'string') {
      lastObservedText = text.trim();
    }
  }

  function start(initialEnabled) {
    stop();
    enabled = initialEnabled !== false;
    if (enabled) seedBaseline();
    timer = setInterval(() => {
      try {
        const serverHandle = getServerHandle();
        if (!enabled || isQuitting() || !serverHandle) return;
        const next = readSequence();
        if (next && next === sequence) return;
        const text = (clipboard.readText() || '').trim();
        if (next && !text) {
          const image = clipboard.readImage();
          if (image.isEmpty() && clipboard.availableFormats().some(f => /image|png|bitmap|dib/i.test(f))) return;
          if (!image.isEmpty()) {
            const png = image.toPNG();
            if (png.length && png.length <= 15 * 1024 * 1024) serverHandle.ingestDesktopImage(png);
          }
          sequence = next;
          lastObservedText = lastObservedImgSig = '';
          return;
        }
        sequence = next;
        if (text) {
          if (text !== lastObservedText) {
            lastObservedText = text;
            lastObservedImgSig = '';
            if (text.length <= 100_000) {
              serverHandle.ingestDesktopText(text);
            }
          }
          return;
        }
        lastObservedText = '';
        const sig = readCurrentImageSig();
        if (sig && sig !== lastObservedImgSig) {
          lastObservedImgSig = sig;
          const img = clipboard.readImage();
          if (!img.isEmpty()) {
            const png = img.toPNG();
            if (png.length > 0 && png.length <= 15 * 1024 * 1024) {
              serverHandle.ingestDesktopImage(png);
            }
          }
        }
      } catch {
        // ignore transient clipboard lock errors from other apps
      }
    }, 900);
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  function setEnabled(nextEnabled) {
    const val = nextEnabled !== false;
    if (val && !enabled) seedBaseline();
    enabled = val;
  }

  function handleExternalClipAdded(clip, meta) {
    const serverHandle = getServerHandle();
    if (!enabled || isQuitting() || !serverHandle || !clip) return;
    if (meta?.source === 'pc-auto' || meta?.isLocal) return;
    try {
      if (clip.kind === 'text' && clip.text) {
        writeText(clip.text);
      } else if (clip.kind === 'image' && clip.storedName) {
        const imgPath = path.join(serverHandle.getUploadsDir(), path.basename(clip.storedName));
        writeImageFromPath(imgPath);
      } else if (clip.kind === 'file' && clip.storedName) {
        const filePath = path.join(serverHandle.getUploadsDir(), path.basename(clip.storedName));
        writeFileFromPath(filePath, clip.fileName, serverHandle.getUploadsDir());
      }
    } catch (err) {
      console.warn('[clipboard-sync] write failed:', err.message);
    }
  }

  return {
    start,
    stop,
    setEnabled,
    seedBaseline,
    ignoreNextText,
    writeText,
    writeImageFromPath,
    writeImage,
    writeFileFromPath,
    handleExternalClipAdded,
    cleanClipText,
  };
}

module.exports = {
  createClipboardSync,
  cleanClipText,
  sanitizeClipboardFileName,
  buildDropFilesBuffer,
  prepareNamedClipboardFile,
};
