import fs from 'node:fs';
import path from 'node:path';
import {
  ROOT_DIR,
  cleanupExpiredClips,
  getLocalDateKey,
  mutateDb,
  normalizeDockSettings,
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
  const { PORT, options, broadcast, onSettingsChanged } = ctx;

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, port: PORT, time: Date.now() });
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
    const db = readDb();
    const network = await getNetworkSnapshot(PORT, req.query.ip);
    const software = getCachedReleasesSnapshot(db.software);
    res.json({
      reminders: db.reminders,
      waterLogs: db.waterLogs,
      clips: db.clips,
      software,
      settings: db.settings,
      network,
      serverDate: getLocalDateKey(),
    });
  });

  app.get('/api/network', async (req, res) => {
    const network = await getNetworkSnapshot(PORT, req.query.ip);
    res.json(network);
  });

  app.post('/api/sync/offline', (req, res) => {
    const incomingReminders = Array.isArray(req.body?.reminders) ? req.body.reminders : [];
    const incomingWater =
      req.body?.waterLogs && typeof req.body.waterLogs === 'object' ? req.body.waterLogs : {};

    let result = { reminders: [], waterLogs: {} };
    mutateDb((db) => {
      db.waterLogs = db.waterLogs || {};
      for (const [dateKey, count] of Object.entries(incomingWater)) {
        const numeric = Math.max(0, Number(count) || 0);
        if (numeric > (db.waterLogs[dateKey] || 0)) {
          db.waterLogs[dateKey] = numeric;
        }
      }

      for (const incoming of incomingReminders) {
        if (!incoming?.id) continue;
        const existing = db.reminders.find((r) => r.id === incoming.id);
        if (existing) {
          if (incoming.checkins && typeof incoming.checkins === 'object') {
            existing.checkins = existing.checkins || {};
            for (const [slotKey, ts] of Object.entries(incoming.checkins)) {
              const incomingTs = Number(ts) || 0;
              if (incomingTs > (existing.checkins[slotKey] || 0)) {
                existing.checkins[slotKey] = incomingTs;
              }
            }
          }
        } else {
          db.reminders.push({
            ...incoming,
            checkins: incoming.checkins || {},
            firedKeys: incoming.firedKeys || {},
            snoozedUntil: null,
          });
        }
      }

      result = { reminders: db.reminders, waterLogs: db.waterLogs };
    });

    broadcast('reminders:changed', { at: Date.now() });
    res.json(result);
  });

  app.put('/api/settings', (req, res) => {
    const body = req.body || {};
    let updated = null;
    mutateDb((db) => {
      db.settings = {
        ...db.settings,
        ...(body.autoExpireDays !== undefined
          ? { autoExpireDays: Math.min(Math.max(Number(body.autoExpireDays) || 7, 1), 90) }
          : {}),
        ...(body.pcNativeToast !== undefined ? { pcNativeToast: Boolean(body.pcNativeToast) } : {}),
        ...(body.autoSyncClipboard !== undefined
          ? { autoSyncClipboard: Boolean(body.autoSyncClipboard) }
          : {}),
        ...(body.launcherHotkey !== undefined
          ? { launcherHotkey: String(body.launcherHotkey || '').trim() }
          : {}),
        ...(body.clipboardHotkey !== undefined
          ? { clipboardHotkey: String(body.clipboardHotkey || '').trim() }
          : {}),
        ...(body.pasteFileHotkey !== undefined
          ? { pasteFileHotkey: String(body.pasteFileHotkey || '').trim() }
          : {}),
        ...(body.pinImageHotkey !== undefined
          ? { pinImageHotkey: String(body.pinImageHotkey || '').trim() }
          : {}),
        ...(body.topmostHotkey !== undefined
          ? { topmostHotkey: String(body.topmostHotkey || '').trim() }
          : {}),
        ...(body.dock && typeof body.dock === 'object'
          ? { dock: normalizeDockSettings(body.dock, db.settings.dock) }
          : {}),
        ...(body.pushUrl !== undefined ? { pushUrl: String(body.pushUrl || '').trim() } : {}),
        ...(body.pushType !== undefined ? { pushType: body.pushType } : {}),
        ...(body.githubMirror !== undefined
          ? { githubMirror: String(body.githubMirror || '').trim() }
          : {}),
        ...(body.useMirror !== undefined ? { useMirror: Boolean(body.useMirror) } : {}),
      };
      updated = db.settings;
    });
    broadcast('settings:changed', { settings: updated });
    onSettingsChanged?.(updated);
    res.json({ settings: updated });
  });
}
