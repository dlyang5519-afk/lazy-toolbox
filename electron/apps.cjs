const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { buildPinyinKeys } = require('./modules/windows.cjs');

const SKIP_NAME_RE =
  /(uninstall|卸载|帮助|readme|documentation|manual|license|website|主页|官网|修复|repair|release notes|更新日志|changelog|faq)/i;

async function scanDir(dir, source, depth, found) {
  if (!dir) return;
  const entries = await fs.readdir(dir, {withFileTypes:true}).catch(() => []);
  for (const entry of entries) {
    const full = path.join(dir,entry.name);
    if (entry.isDirectory() && depth) await scanDir(full,source,depth-1,found);
    if (!entry.isFile() || !/\.(lnk|url|exe)$/i.test(entry.name)) continue;
    const name = path.parse(entry.name).name.trim();
    const key = name.toLowerCase();
    if (name && !SKIP_NAME_RE.test(name) && !found.has(key)) found.set(key, {name,path:full,source});
  }
}

function sortApps(list) {
  list.sort((a,b) => b.usage - a.usage || (a.source === b.source
    ? a.name.localeCompare(b.name,'zh-CN') : a.source === 'desktop' ? -1 : 1));
}

function createAppIndexer({app, shell, dataDir}) {
  let cachedApps = [], lastScanAt = 0, scanning, usage, writing;
  const usageFile = path.join(dataDir, 'launcher-usage.json');
  function loadUsage() {
    return usage ||= fs.readFile(usageFile,'utf8').then(JSON.parse)
      .then(value => value && typeof value === 'object' && !Array.isArray(value) ? value : {})
      .catch(() => ({}));
  }

  async function recordUsage(target) {
    const counts = await loadUsage();
    counts[target] = (Number(counts[target]) || 0) + 1;
    const row = cachedApps.find(item => item.path === target);
    if (row) { row.usage = counts[target]; sortApps(cachedApps); }
    // Coalesce overlapping launches. One writer owns its temporary file.
    if (writing) return writing;
    writing = (async () => {
      await fs.mkdir(dataDir,{recursive:true});
      let content;
      do {
        content = JSON.stringify(counts);
        const tmp = usageFile + '.' + randomUUID() + '.tmp';
        try {
          await fs.writeFile(tmp,content,{flag:'wx'});
          await fs.rename(tmp,usageFile);
        } catch (err) {
          if (err.code !== 'EEXIST') await fs.unlink(tmp).catch(() => {});
          break;
        }
      } while (content !== JSON.stringify(counts));
    })().catch(() => {}).finally(() => { writing = null; });
    await writing;
  }

  async function scan() {
    const found = new Map();
    // First occurrence wins, with the user's desktop taking precedence.
    try { await scanDir(app.getPath('desktop'),'desktop',0,found); } catch {}
    if (process.platform === 'win32') {
      await scanDir('C:\\Users\\Public\\Desktop','desktop',0,found);
      for (const root of [process.env.APPDATA,process.env.ProgramData]) {
        if (root) await scanDir(path.join(root,'Microsoft','Windows','Start Menu','Programs'),'startmenu',3,found);
      }
    }
    const counts = await loadUsage();
    const old = new Map(cachedApps.map(a => [a.path,a]));
    const list = [...found.values()];
    for (let i=0; i<list.length; i+=12) {
      await Promise.all(list.slice(i,i+12).map(async item => {
        const prev = old.get(item.path);
        if (prev?.icon) return Object.assign(item,prev);
        Object.assign(item,buildPinyinKeys(item.name));
        try {
          const img = await app.getFileIcon(item.path, {size:'normal'});
          item.icon = img && !img.isEmpty() ? img.toDataURL() : '';
        } catch { item.icon = ''; }
      }));
      await new Promise(setImmediate);
    }
    for (const item of list) item.usage = Number(counts[item.path]) || 0;
    sortApps(list);
    cachedApps = list;
    lastScanAt = Date.now();
    return list;
  }

  const isStale = () => !lastScanAt || Date.now()-lastScanAt > 300000;
  async function getApps(force = false) {
    if (!force && !isStale()) return cachedApps;
    return scanning ||= scan().finally(() => { scanning = null; });
  }

  async function launchApp(targetPath) {
    if (!targetPath || typeof targetPath !== 'string') return { ok: false, error: '无效路径' };
    try {
      const errMsg = await shell.openPath(targetPath);
      if (errMsg) return { ok: false, error: errMsg };
      await recordUsage(targetPath);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err?.message || '启动失败' };
    }
  }

  return { getApps, getCachedApps: () => cachedApps, isStale, launchApp,
    warmUp: () => getApps().catch(() => {}) };
}

module.exports = { createAppIndexer };
