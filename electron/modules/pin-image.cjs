const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_PINS = 6;
const PAD = 8;

function formatStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

function createPinImageManager({
  app,
  BrowserWindow,
  clipboard,
  clipboardSync,
  ipcMain,
  nativeImage,
  screen,
  shell,
  electronDir,
  getServerHandle,
  showSimpleNotification,
}) {
  const pins = new Map();
  const byWebContentsId = new Map();
  let ipcRegistered = false;

  function registerIpc() {
    if (ipcRegistered) return;
    ipcRegistered = true;

    ipcMain.on('pin:resize', (event, rawScale) => {
      const entry = byWebContentsId.get(event.sender.id);
      if (!entry || entry.win.isDestroyed()) return;
      const scale = Math.min(3, Math.max(0.25, Number(rawScale) || 1));
      entry.scale = scale;
      const b = entry.win.getBounds();
      const cx = b.x + b.width / 2;
      const cy = b.y + b.height / 2;
      const nextW = Math.max(120, Math.round(entry.naturalWidth * scale) + PAD);
      const nextH = Math.max(90, Math.round(entry.naturalHeight * scale) + PAD);
      entry.win.setBounds({
        x: Math.round(cx - nextW / 2),
        y: Math.round(cy - nextH / 2),
        width: nextW,
        height: nextH,
      });
    });

    ipcMain.on('pin:set-opacity', (event, rawAlpha) => {
      const entry = byWebContentsId.get(event.sender.id);
      if (!entry || entry.win.isDestroyed()) return;
      const alpha = Math.min(1, Math.max(0.3, Number(rawAlpha) || 1));
      entry.opacity = alpha;
      entry.win.setOpacity(alpha);
    });

    ipcMain.handle('pin:copy', (event) => {
      const entry = byWebContentsId.get(event.sender.id);
      if (!entry) return { ok: false };
      const img = nativeImage.createFromBuffer(entry.buffer);
      if (img.isEmpty()) return { ok: false };
      clipboardSync.writeImage(img);
      return { ok: true };
    });

    ipcMain.handle('pin:save-desktop', async (event) => {
      const entry = byWebContentsId.get(event.sender.id);
      if (!entry) return { ok: false };
      const desktop = app.getPath('desktop');
      const stamp = formatStamp();
      let outPath = path.join(desktop, `贴屏_${stamp}.png`);
      let n = 2;
      while (fs.existsSync(outPath)) {
        outPath = path.join(desktop, `贴屏_${stamp}_${n}.png`);
        n += 1;
      }
      await fs.promises.writeFile(outPath, entry.buffer, { flag: 'wx' });
      showSimpleNotification?.('贴屏图片已存桌面', path.basename(outPath), () =>
        shell.showItemInFolder(outPath)
      );
      return { ok: true, path: outPath };
    });

    ipcMain.on('pin:close', (event) => {
      const entry = byWebContentsId.get(event.sender.id);
      if (entry && !entry.win.isDestroyed()) {
        entry.win.close();
      }
    });
  }

  async function resolveImageBuffer(clipId) {
    const serverHandle = getServerHandle?.();

    if (clipId && serverHandle) {
      const clip = serverHandle.getClips().find((c) => c.id === clipId);
      if (clip && clip.kind === 'image' && clip.storedName) {
        const imgPath = path.join(serverHandle.getUploadsDir(), path.basename(clip.storedName));
        if (fs.existsSync(imgPath)) {
          return fs.promises.readFile(imgPath).catch(() => null);
        }
      }
    }

    try {
      const img = clipboard.readImage();
      if (img && !img.isEmpty()) {
        const png = img.toPNG();
        if (png && png.length > 0) return png;
      }
    } catch {
      // ignore
    }

    // Fallback to most recent image clip in toolbox history
    if (serverHandle) {
      const latestImg = serverHandle.getClips().find((c) => c.kind === 'image' && c.storedName);
      if (latestImg) {
        const imgPath = path.join(serverHandle.getUploadsDir(), path.basename(latestImg.storedName));
        if (fs.existsSync(imgPath)) {
          return fs.promises.readFile(imgPath).catch(() => null);
        }
      }
    }

    return null;
  }

  async function decodeRaster(raw) {
    const image = nativeImage.createFromBuffer(raw);
    if (!image.isEmpty()) return image;
    const gif = raw.toString('ascii', 0, 3) === 'GIF';
    if (!gif && raw.toString('ascii', 8, 12) !== 'WEBP') return image;
    // Chromium can decode GIF/WebP first frames even when nativeImage cannot.
    const decoder = new BrowserWindow({ show: false, webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false,
    } });
    try {
      await decoder.loadURL('data:text/html,<canvas></canvas>');
      const data = 'data:image/' + (gif ? 'gif' : 'webp') + ';base64,' + raw.toString('base64');
      const png = await decoder.webContents.executeJavaScript(`(async () => {
        const img = new Image();
        img.src = ${JSON.stringify(data)};
        await img.decode();
        const c = document.querySelector('canvas');
        if (img.width * img.height > 32000000) throw Error('图片太大');
        c.width = img.width; c.height = img.height;
        c.getContext('2d').drawImage(img, 0, 0);
        return c.toDataURL();
      })()`);
      return nativeImage.createFromDataURL(png);
    } catch { return image; }
    finally { decoder.destroy(); }
  }

  async function pinFromClipboardOrClip(clipId = '') {
    registerIpc();
    const rawBuf = await resolveImageBuffer(clipId);
    if (!rawBuf || rawBuf.length === 0) {
      showSimpleNotification?.('没有可贴屏的图片', '先截图或复制一张图片再试');
      return { ok: false, error: '没有可贴屏的图片' };
    }

    const img = await decodeRaster(rawBuf);
    if (img.isEmpty()) {
      showSimpleNotification?.('图片格式不支持', '请换一张 PNG/JPG 图片再试');
      return { ok: false, error: '图片无法解析' };
    }

    // Enforce max open pin windows
    while (pins.size >= MAX_PINS) {
      const oldestKey = pins.keys().next().value;
      const oldest = pins.get(oldestKey);
      pins.delete(oldestKey);
      if (oldest?.win && !oldest.win.isDestroyed()) {
        oldest.win.close();
      }
    }

    const size = img.getSize();
    const naturalWidth = Math.max(80, size.width || 320);
    const naturalHeight = Math.max(80, size.height || 240);
    const pngBuffer = img.toPNG();

    // Fit nicely between 180 and 560 px on initial open
    const maxDim = Math.max(naturalWidth, naturalHeight);
    let initialScale = 1;
    if (maxDim > 560) initialScale = 560 / maxDim;
    else if (maxDim < 180) initialScale = 180 / maxDim;

    const winW = Math.max(140, Math.round(naturalWidth * initialScale) + PAD);
    const winH = Math.max(100, Math.round(naturalHeight * initialScale) + PAD);

    const cursor = screen.getCursorScreenPoint();
    const { workArea } = screen.getDisplayNearestPoint(cursor);
    const offset = (pins.size % 4) * 22;
    const x = Math.min(
      workArea.x + workArea.width - winW - 8,
      Math.max(workArea.x + 8, Math.round(cursor.x - winW / 2 + offset))
    );
    const y = Math.min(
      workArea.y + workArea.height - winH - 8,
      Math.max(workArea.y + 8, Math.round(cursor.y - winH / 2 + offset))
    );

    const id = crypto.randomBytes(8).toString('hex');
    const win = new BrowserWindow({
      x,
      y,
      width: winW,
      height: winH,
      frame: false,
      transparent: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      show: false,
      webPreferences: {
        preload: path.join(electronDir, 'pin-preload.cjs'),
        nodeIntegration: false,
        contextIsolation: true,
        spellcheck: false,
      },
    });
    win.setAlwaysOnTop(true, 'pop-up-menu');
    win.loadFile(path.join(electronDir, 'pin-image.html'));

    const wcId = win.webContents.id;
    const entry = {
      id,
      win,
      buffer: pngBuffer,
      naturalWidth,
      naturalHeight,
      scale: initialScale,
      opacity: 1,
    };
    pins.set(id, entry);
    byWebContentsId.set(wcId, entry);

    win.webContents.once('did-finish-load', () => {
      if (win.isDestroyed()) return;
      win.webContents.send('pin:init', {
        dataUrl: img.toDataURL(),
        scale: initialScale,
        opacity: 1,
      });
      win.showInactive();
    });
    win.on('closed', () => {
      pins.delete(id);
      byWebContentsId.delete(wcId);
    });

    return { ok: true, id };
  }

  function destroyAll() {
    for (const entry of pins.values()) {
      try {
        if (entry.win && !entry.win.isDestroyed()) entry.win.destroy();
      } catch {
        // ignore
      }
    }
    pins.clear();
    byWebContentsId.clear();
  }

  return {
    registerIpc,
    pinFromClipboardOrClip,
    destroyAll,
    getOpenCount: () => pins.size,
  };
}

module.exports = { createPinImageManager };
