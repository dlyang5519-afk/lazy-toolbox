const fs = require('node:fs');
const path = require('node:path');
const { writeExclusive } = require('../../server/clipboard.cjs');
const { execFile } = require('node:child_process');

function formatStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

async function writeUnique(dir, stem, ext, data) {
  await fs.promises.mkdir(dir, {recursive:true});
  for (let n = 1; ; n++) {
    const target = path.join(dir, stem + (n === 1 ? '' : '_' + n) + ext);
    try {
      await writeExclusive(target, data);
      return target;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
  }
}

function createPasteToFileManager({
  app,
  clipboard,
  shell,
  electronDir,
  windowManager,
  showSimpleNotification,
}) {
  const scriptPath = path.join(electronDir, 'scripts', 'get-explorer-path.ps1');

  function queryExplorerDir(hwnd, title) {
    return new Promise((resolve) => {
      if (!hwnd) {
        resolve('');
        return;
      }
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, String(hwnd), String(title || '')],
        { windowsHide: true, timeout: 3500, encoding: 'utf8' },
        async (err, stdout) => {
          if (err) {
            resolve('');
            return;
          }
          const dir = String(stdout || '').trim().split(/\r?\n/)[0]?.trim() || '';
          const stat = dir && await fs.promises.stat(dir).catch(() => null);
          resolve(stat?.isDirectory() ? dir : '');
        }
      );
    });
  }

  async function resolveTargetDirectory(explicitTarget) {
    const desktopDir = app.getPath('desktop');
    if (explicitTarget === 'desktop') {
      return { dir: desktopDir, label: '桌面' };
    }
    const fg = windowManager?.getForegroundWindowInfo?.();
    if (fg && fg.className === 'CabinetWClass' && fg.hwnd) {
      const explorerDir = await queryExplorerDir(fg.hwnd, fg.title);
      if (explorerDir) {
        return {
          dir: explorerDir,
          label: path.basename(explorerDir) || explorerDir,
        };
      }
    }
    return { dir: desktopDir, label: '桌面' };
  }

  async function pasteNow(opts = {}) {
    // Snapshot the clipboard before waiting for the Explorer directory lookup.
    const stamp = formatStamp();
    let image, text;
    try { image = clipboard.readImage(); } catch {}
    const isImage = image && !image.isEmpty();
    if (!isImage) {
      try { text = clipboard.readText(); } catch {}
    }
    if (isImage || text?.trim()) {
      try {
        const { dir, label } = await resolveTargetDirectory(opts.target);
        const outPath = isImage
          ? await writeUnique(dir, `贴图_${stamp}`, '.png', image.toPNG())
          : await writeUnique(dir, `剪贴文本_${stamp}`, '.txt', text);
        const fileName = path.basename(outPath);
        showSimpleNotification?.(
          `已存入「${label}」`,
          `${fileName}（点击定位文件）`,
          () => shell.showItemInFolder(outPath)
        );
        return { ok:true, kind:isImage ? 'image' : 'text', path:outPath, fileName, dirLabel:label };
      } catch (err) {
        console.warn('[paste-to-file]', err.message);
        return {ok:false, error:err.message};
      }
    }

    showSimpleNotification?.('剪贴板为空', '先复制一张图片或一段文字再按快捷键');
    return { ok: false, empty: true };
  }

  return { pasteNow, resolveTargetDirectory };
}

module.exports = { createPasteToFileManager, formatStamp, writeUnique };
