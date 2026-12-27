const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

function formatStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

function uniqueFilePath(dir, stem, ext) {
  let candidate = path.join(dir, `${stem}${ext}`);
  let n = 2;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${stem}_${n}${ext}`);
    n += 1;
  }
  return candidate;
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
      if (!hwnd || !fs.existsSync(scriptPath)) {
        resolve('');
        return;
      }
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, String(hwnd), String(title || '')],
        { windowsHide: true, timeout: 3500, encoding: 'utf8' },
        (err, stdout) => {
          if (err) {
            resolve('');
            return;
          }
          const dir = String(stdout || '').trim().split(/\r?\n/)[0]?.trim() || '';
          if (dir && fs.existsSync(dir)) {
            try {
              if (fs.statSync(dir).isDirectory()) {
                resolve(dir);
                return;
              }
            } catch {
              // ignore
            }
          }
          resolve('');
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
    const { dir, label } = await resolveTargetDirectory(opts.target);
    fs.mkdirSync(dir, { recursive: true });
    const stamp = formatStamp();

    // 1) Image first (classic PasteEx workflow)
    try {
      const img = clipboard.readImage();
      if (img && !img.isEmpty()) {
        const png = img.toPNG();
        if (png && png.length > 0) {
          const outPath = uniqueFilePath(dir, `贴图_${stamp}`, '.png');
          fs.writeFileSync(outPath, png);
          const fileName = path.basename(outPath);
          showSimpleNotification?.(
            `已存入「${label}」`,
            `${fileName}（点击定位文件）`,
            () => shell.showItemInFolder(outPath)
          );
          return { ok: true, kind: 'image', path: outPath, fileName, dirLabel: label };
        }
      }
    } catch (err) {
      console.warn('[paste-to-file] image read failed:', err?.message || err);
    }

    // 2) Text fallback
    try {
      const text = String(clipboard.readText() || '');
      if (text.trim()) {
        const outPath = uniqueFilePath(dir, `剪贴文本_${stamp}`, '.txt');
        fs.writeFileSync(outPath, text, 'utf8');
        const fileName = path.basename(outPath);
        showSimpleNotification?.(
          `已存入「${label}」`,
          `${fileName}（点击定位文件）`,
          () => shell.showItemInFolder(outPath)
        );
        return { ok: true, kind: 'text', path: outPath, fileName, dirLabel: label };
      }
    } catch (err) {
      console.warn('[paste-to-file] text read failed:', err?.message || err);
    }

    showSimpleNotification?.('剪贴板为空', '先复制一张图片或一段文字再按快捷键');
    return { ok: false, empty: true };
  }

  return { pasteNow, resolveTargetDirectory };
}

module.exports = { createPasteToFileManager };
