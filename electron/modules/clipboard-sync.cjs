const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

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
        'vd_source', 'buvid', 'mid', 'p', 'fbclid', 'gclid',
      ];
      for (const k of dropKeys) u.searchParams.delete(k);
      text = u.toString();
    } catch {
      // keep raw URL
    }
  }
  return text;
}

function createClipboardSync({ clipboard, nativeImage, getServerHandle, isQuitting }) {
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
  }

  function writeImageFromPath(imgPath) {
    if (!imgPath || !fs.existsSync(imgPath)) return false;
    const img = nativeImage.createFromPath(imgPath);
    if (img.isEmpty()) return false;
    lastObservedText = '';
    clipboard.writeImage(img);
    lastObservedImgSig = readCurrentImageSig();
    return true;
  }

  function ignoreNextText(text) {
    if (typeof text === 'string') {
      lastObservedText = text.trim();
    }
  }

  function start(initialEnabled) {
    stop();
    enabled = initialEnabled !== false;
    seedBaseline();
    timer = setInterval(() => {
      try {
        const serverHandle = getServerHandle();
        if (!enabled || isQuitting() || !serverHandle) return;
        const text = (clipboard.readText() || '').trim();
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
    handleExternalClipAdded,
    cleanClipText,
  };
}

module.exports = { createClipboardSync, cleanClipText };
