import { snapshot } from '../reminder-service.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {
  ROOT_DIR,
  cleanupExpiredClips,
  getLocalDateKey,
  readDb,
} from '../store.mjs';
import { getNetworkSnapshot } from '../network.mjs';
import { getCachedReleasesSnapshot } from '../github.mjs';

function readAppVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
    if (pkg?.version) return String(pkg.version);
  } catch {
    // ignore
  }
  return '1.1.0';
}

function findLatestOutputApk(outputsDir) {
  try {
    if (!fs.existsSync(outputsDir)) return null;
    const dirs = fs
      .readdirSync(outputsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name.startsWith('懒人工具箱-Android-'))
      .map((d) => path.join(outputsDir, d.name, '懒人工具箱.apk'))
      .filter((p) => fs.existsSync(p) && fs.statSync(p).isFile())
      .map((p) => ({ p, mtime: fs.statSync(p).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
    return dirs[0]?.p || null;
  } catch {
    return null;
  }
}

function resolveApkCandidate(customApkPath) {
  if (customApkPath && fs.existsSync(customApkPath) && fs.statSync(customApkPath).isFile()) return customApkPath;
  const version = readAppVersion();
  const candidates = [
    customApkPath,
    process.env.LAZYBOX_APK_PATH,
    path.join(ROOT_DIR, 'downloads', 'lazy-toolbox.apk'),
    path.resolve(ROOT_DIR, '..', 'outputs', `懒人工具箱-Android-${version}`, '懒人工具箱.apk'),
    path.resolve(ROOT_DIR, '..', '..', '..', `懒人工具箱-Android-${version}`, '懒人工具箱.apk'),
    findLatestOutputApk(path.resolve(ROOT_DIR, '..', 'outputs')),
    findLatestOutputApk(path.resolve(ROOT_DIR, '..', '..', '..')),
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // ignore
    }
  }
  return null;
}

export function registerSystemRoutes(app, ctx) {
  const { options } = ctx;

  if (options.takeDrop) {
    app.get('/api/desktop/drop', async (req, res) => {
      if (!ctx.isLocalRequest(req)) return res.sendStatus(403);
      const file = await options.takeDrop(req.get('X-Drop-Ticket'));
      if (!file) return res.sendStatus(404);
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', 'attachment');
      res.sendFile(file, { acceptRanges: false, cacheControl: false });
    });
  }

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, port: ctx.PORT, time: Date.now() });
  });

  app.get('/api/apk-info', (_req, res) => {
    const apkFile = resolveApkCandidate(options.apkPath);
    if (!apkFile) {
      return res.json({ available: false, size: 0, downloadPath: '/downloads/lazy-toolbox.apk' });
    }
    const stat = fs.statSync(apkFile);
    res.json({
      available: true,
      size: stat.size,
      fileName: '懒人工具箱.apk',
      downloadPath: '/downloads/lazy-toolbox.apk',
    });
  });

  app.get('/downloads/lazy-toolbox.apk', (_req, res) => {
    const apkFile = resolveApkCandidate(options.apkPath);
    if (!apkFile) return res.status(404).send('暂未打包安卓安装包');
    const encoded = encodeURIComponent('懒人工具箱.apk');
    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encoded}`);
    res.sendFile(apkFile);
  });

  app.get('/api/bootstrap', async (req, res) => {
    cleanupExpiredClips();
    const network = await getNetworkSnapshot(ctx.PORT, req.query.ip);
    const db = readDb();
    const software = getCachedReleasesSnapshot(db.software);
    res.json({
      ...snapshot(db),
      eventVersion: ctx.eventVersion(),
      clips: db.clips,
      software,
      settings: db.settings,
      network,
      serverDate: getLocalDateKey(),
    });
  });

  app.get('/api/network', async (req, res) => {
    const network = await getNetworkSnapshot(ctx.PORT, req.query.ip);
    res.json(network);
  });

  app.post('/api/sync/offline', (req, res) => {
    const { actions, legacy } = req.body || {};
    try {
      const state = ctx.reminders.commit(actions ?? [], actions ? legacy : req.body);
      res.json({ ...state, acknowledged: (actions || []).map(a => a.opId) });
    } catch (err) {
      if (err.code) throw err;
      res.status(400).json({ error: err.message });
    }
  });

  app.put('/api/settings', (req, res) => {
    res.json({ settings: ctx.updateSettings(req.body) });
  });
}
