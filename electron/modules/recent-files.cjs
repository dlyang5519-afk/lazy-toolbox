const fs = require('node:fs');
const path = require('node:path');
const { buildPinyinKeys } = require('./windows.cjs');

const SKIP_EXTS = new Set(['.lnk', '.url', '.ini', '.tmp', '.crdownload', '.part', '.db']);
const SKIP_NAMES = new Set(['desktop.ini', 'thumbs.db']);

function createRecentFilesManager({ app, shell }) {
  const iconCache = new Map();

  async function getIcon(filePath) {
    if (iconCache.has(filePath)) return iconCache.get(filePath);
    try {
      const img = await app.getFileIcon(filePath, { size: 'normal' });
      const dataUrl = img && !img.isEmpty() ? img.toDataURL() : '';
      iconCache.set(filePath, dataUrl);
      return dataUrl;
    } catch {
      iconCache.set(filePath, '');
      return '';
    }
  }

  function pushCandidate(map, fullPath, fallbackLabel) {
    if (!fullPath || typeof fullPath !== 'string') return;
    const normalized = path.normalize(fullPath);
    const key = normalized.toLowerCase();
    if (map.has(key)) return;
    const base = path.basename(normalized);
    if (!base || SKIP_NAMES.has(base.toLowerCase())) return;
    const ext = path.extname(base).toLowerCase();
    if (SKIP_EXTS.has(ext)) return;

    try {
      const stat = fs.statSync(normalized);
      if (!stat.isFile()) return;
      map.set(key, {
        name: base,
        path: normalized,
        dirName: fallbackLabel || path.basename(path.dirname(normalized)),
        size: stat.size,
        mtimeMs: stat.mtimeMs,
      });
    } catch {
      // missing or inaccessible target
    }
  }

  function scanFlatDir(map, dir, label) {
    if (!dir) return;
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        pushCandidate(map, path.join(dir, entry.name), label);
      }
    } catch {
      // ignore
    }
  }

  async function getRecentFiles(limit = 30) {
    const map = new Map();

    try {
      scanFlatDir(map, app.getPath('downloads'), '下载');
    } catch {
      // ignore
    }
    try {
      scanFlatDir(map, app.getPath('desktop'), '桌面');
    } catch {
      // ignore
    }

    if (process.platform === 'win32' && process.env.APPDATA) {
      const recentDir = path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Recent');
      try {
        const entries = fs.readdirSync(recentDir, { withFileTypes: true });
        for (const entry of entries) {
          if (!entry.isFile() || path.extname(entry.name).toLowerCase() !== '.lnk') continue;
          try {
            const info = shell.readShortcutLink(path.join(recentDir, entry.name));
            if (info?.target) pushCandidate(map, info.target, '');
          } catch {
            // ignore broken shortcut
          }
        }
      } catch {
        // ignore
      }
    }

    const sorted = Array.from(map.values())
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, limit);

    const out = [];
    for (const item of sorted) {
      const icon = await getIcon(item.path);
      const py = buildPinyinKeys(item.name);
      out.push({
        ...item,
        icon,
        pinyinFull: py.pinyinFull,
        pinyinInitials: py.pinyinInitials,
      });
    }
    return out;
  }

  return { getRecentFiles };
}

module.exports = { createRecentFilesManager };
