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

  async function pushCandidate(map, fullPath, fallbackLabel) {
    if (!fullPath || typeof fullPath !== 'string') return;
    const normalized = path.normalize(fullPath);
    const key = normalized.toLowerCase();
    if (map.has(key)) return;
    const base = path.basename(normalized);
    if (!base || SKIP_NAMES.has(base.toLowerCase())) return;
    const ext = path.extname(base).toLowerCase();
    if (SKIP_EXTS.has(ext)) return;

    try {
      const stat = await fs.promises.stat(normalized);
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

  let snapshot, expiresAt = 0, scanning, requested = 30;
  async function scan() {
    const map = new Map();
    async function visit(dir, label) {
      if (!dir) return;
      const entries = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => []);
      // Bound outstanding stats, and yield between batches of synchronous COM calls.
      for (let i = 0; i < entries.length; i += 16) {
        await Promise.all(entries.slice(i, i+16).map(async entry => {
          if (!entry.isFile()) return;
          const full = path.join(dir,entry.name);
          if (label) return pushCandidate(map, full, label);
          if (path.extname(entry.name).toLowerCase() !== '.lnk') return;
          try { await pushCandidate(map, shell.readShortcutLink(full)?.target); } catch {}
        }));
        await new Promise(setImmediate);
      }
    }
    for (const [key,label] of [['downloads','下载'], ['desktop','桌面']]) {
      try { await visit(app.getPath(key), label); } catch {}
    }
    if (process.platform === 'win32' && process.env.APPDATA) {
      await visit(path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Recent'));
    }
    const sorted = [...map.values()].sort((a,b) => b.mtimeMs - a.mtimeMs);
    const live = new Set(sorted.slice(0,60).map(item => item.path));
    for (const key of iconCache.keys()) if (!live.has(key)) iconCache.delete(key);
    snapshot = sorted.slice(0, Math.max(60,requested)).map(item => ({item}));
    expiresAt = Date.now() + 1000;
  }

  async function getRecentFiles(limit = 30) {
    if (!snapshot || Date.now() >= expiresAt || limit > Math.max(60,requested)) {
      requested = scanning ? Math.max(limit,requested) : limit;
      scanning ||= scan().finally(() => { scanning = null; });
      await scanning;
    }
    return Promise.all(snapshot.slice(0,limit).map(entry => {
      const { item } = entry;
      return entry.result ||= getIcon(item.path).then(icon => ({ ...item, icon, ...buildPinyinKeys(item.name) }));
    }));
  }

  return { getRecentFiles };
}

module.exports = { createRecentFilesManager };
