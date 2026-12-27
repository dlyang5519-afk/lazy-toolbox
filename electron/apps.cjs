const fs = require('node:fs');
const path = require('node:path');
const { buildPinyinKeys } = require('./modules/windows.cjs');

const SKIP_NAME_RE =
  /(uninstall|卸载|帮助|readme|documentation|manual|license|website|主页|官网|修复|repair|release notes|更新日志|changelog|faq)/i;

const ALLOWED_EXTS = new Set(['.lnk', '.url', '.exe']);

function scanDir(dir, source, maxDepth, currentDepth, results) {
  if (!dir || currentDepth > maxDepth) return;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (currentDepth < maxDepth) {
        scanDir(fullPath, source, maxDepth, currentDepth + 1, results);
      }
      continue;
    }
    if (!entry.isFile()) continue;

    const ext = path.extname(entry.name).toLowerCase();
    if (!ALLOWED_EXTS.has(ext)) continue;

    const name = path.basename(entry.name, ext).trim();
    if (!name || SKIP_NAME_RE.test(name)) continue;

    results.push({ name, path: fullPath, source, ext });
  }
}

function createAppIndexer({ app, shell, dataDir }) {
  const iconCache = new Map();
  let cachedApps = [];
  let lastScanAt = 0;
  let usageMap = null;
  let scanPromise = null;

  const usageFile = path.join(dataDir, 'launcher-usage.json');

  function loadUsage() {
    if (usageMap) return usageMap;
    try {
      if (fs.existsSync(usageFile)) {
        const parsed = JSON.parse(fs.readFileSync(usageFile, 'utf8'));
        if (parsed && typeof parsed === 'object') {
          usageMap = parsed;
          return usageMap;
        }
      }
    } catch {
      // ignore corrupt usage cache
    }
    usageMap = {};
    return usageMap;
  }

  function saveUsage() {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      const tmp = `${usageFile}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(usageMap || {}, null, 2), 'utf8');
      fs.renameSync(tmp, usageFile);
    } catch {
      // ignore
    }
  }

  function recordUsage(targetPath) {
    const map = loadUsage();
    map[targetPath] = (Number(map[targetPath]) || 0) + 1;
    saveUsage();
    cachedApps = cachedApps.map((item) =>
      item.path === targetPath ? { ...item, usage: map[targetPath] } : item
    );
    sortApps(cachedApps);
  }

  function sortApps(list) {
    list.sort((a, b) => {
      if ((b.usage || 0) !== (a.usage || 0)) return (b.usage || 0) - (a.usage || 0);
      if (a.source !== b.source) return a.source === 'desktop' ? -1 : 1;
      return a.name.localeCompare(b.name, 'zh-CN');
    });
  }

  function collectRoots() {
    const roots = [];
    try {
      const userDesktop = app.getPath('desktop');
      if (userDesktop) roots.push({ dir: userDesktop, source: 'desktop', maxDepth: 0 });
    } catch {
      // ignore
    }
    if (process.platform === 'win32') {
      roots.push({ dir: 'C:\\Users\\Public\\Desktop', source: 'desktop', maxDepth: 0 });
      const appData = process.env.APPDATA;
      if (appData) {
        roots.push({
          dir: path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
          source: 'startmenu',
          maxDepth: 3,
        });
      }
      const programData = process.env.ProgramData;
      if (programData) {
        roots.push({
          dir: path.join(programData, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
          source: 'startmenu',
          maxDepth: 3,
        });
      }
    }
    return roots;
  }

  async function loadIconDataUrl(filePath) {
    if (iconCache.has(filePath)) return iconCache.get(filePath);
    try {
      const img = await app.getFileIcon(filePath, { size: 'normal' });
      const url = img && !img.isEmpty() ? img.toDataURL() : '';
      iconCache.set(filePath, url);
      return url;
    } catch {
      iconCache.set(filePath, '');
      return '';
    }
  }

  async function runScan() {
    const raw = [];
    for (const root of collectRoots()) {
      scanDir(root.dir, root.source, root.maxDepth, 0, raw);
    }

    // Desktop wins over Start Menu on duplicate display name
    const dedup = new Map();
    for (const item of raw) {
      const key = item.name.toLowerCase();
      const existing = dedup.get(key);
      if (!existing || (existing.source !== 'desktop' && item.source === 'desktop')) {
        dedup.set(key, item);
      }
    }

    const usage = loadUsage();
    const list = Array.from(dedup.values()).map((item) => {
      const py = buildPinyinKeys(item.name);
      return {
        name: item.name,
        path: item.path,
        source: item.source,
        usage: Number(usage[item.path]) || 0,
        icon: iconCache.get(item.path) || '',
        pinyinFull: py.pinyinFull,
        pinyinInitials: py.pinyinInitials,
      };
    });

    sortApps(list);

    // Load icons in small concurrent batches so we never spike CPU/IO
    const batchSize = 12;
    for (let i = 0; i < list.length; i += batchSize) {
      const batch = list.slice(i, i + batchSize);
      await Promise.all(
        batch.map(async (item) => {
          if (!item.icon) {
            item.icon = await loadIconDataUrl(item.path);
          }
        })
      );
    }

    cachedApps = list;
    lastScanAt = Date.now();
    return cachedApps;
  }

  async function getApps(forceRefresh = false) {
    const stale = Date.now() - lastScanAt > 5 * 60_000;
    if (!forceRefresh && cachedApps.length > 0 && !stale) {
      return cachedApps;
    }
    if (scanPromise) return scanPromise;
    scanPromise = runScan().finally(() => {
      scanPromise = null;
    });
    return scanPromise;
  }

  function getCachedApps() {
    return cachedApps;
  }

  function isStale() {
    return cachedApps.length === 0 || Date.now() - lastScanAt > 5 * 60_000;
  }

  async function launchApp(targetPath) {
    if (!targetPath || typeof targetPath !== 'string') return { ok: false, error: '无效路径' };
    try {
      const errMsg = await shell.openPath(targetPath);
      if (errMsg) return { ok: false, error: errMsg };
      recordUsage(targetPath);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err?.message || '启动失败' };
    }
  }

  function warmUp() {
    getApps(false).catch(() => {});
  }

  return {
    getApps,
    getCachedApps,
    isStale,
    launchApp,
    warmUp,
  };
}

module.exports = { createAppIndexer };
