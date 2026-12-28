import { normalizeSettings, normalizeDockSettings, DEFAULT_DOCK_SETTINGS } from './defaults.mjs';
import { reminderService } from './reminder-service.mjs';
import { localAccess } from './access.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import express from 'express';
import {
  ROOT_DIR,
  cleanupExpiredClips,
  createId,
  ensureDirs,
  getLocalDateKey,
  getUploadsDir,
  initStore,
  mutateDb,
  readDb,
  removeStoredFile,
} from './store.mjs';
import { getNetworkSnapshot } from './network.mjs';
import { sendWindowsToast } from './notify.mjs';
import { startScheduler } from './scheduler.mjs';
import { resolveSoftwareList } from './github.mjs';
import { cleanupOldMediaTmp, clearAllMediaTmp } from './media.mjs';
import { startMdnsBroadcaster } from './mdns.mjs';
import { registerSystemRoutes } from './routes/system.mjs';
import { registerReminderRoutes } from './routes/reminders.mjs';
import { registerClipRoutes } from './routes/clips.mjs';
import { registerMediaRoutes } from './routes/media.mjs';
import { registerSoftwareRoutes } from './routes/software.mjs';

const ROUTE_MODULES = [
  registerSystemRoutes,
  registerReminderRoutes,
  registerClipRoutes,
  registerMediaRoutes,
  registerSoftwareRoutes,
];

export async function startServer(options = {}) {
  let PORT = options.port === 0 ? 0 : Number(options.port ?? process.env.PORT) || 3838;
  const DIST_DIR = options.distDir ? path.resolve(options.distDir) : path.join(ROOT_DIR, 'dist');
  const notifyDesktop =
    typeof options.onNativeNotify === 'function' ? options.onNativeNotify : sendWindowsToast;
  const onReminderResolved =
    typeof options.onReminderResolved === 'function' ? options.onReminderResolved : null;
  const onClipAdded =
    typeof options.onClipAdded === 'function' ? options.onClipAdded : null;
  const onOpenOnPc =
    typeof options.onOpenOnPc === 'function' ? options.onOpenOnPc : null;
  const onSettingsChanged =
    typeof options.onSettingsChanged === 'function' ? options.onSettingsChanged : null;

  function isLocalRequest(req) {
    const addr = req.socket?.remoteAddress || req.ip || '';
    return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
  }

  function insertClip(clip) {
    try {
      mutateDb(store => {
        if (clip.opId) {
          store.appliedClipOps ||= {};
          store.appliedClipOps[clip.opId] = clip.createdAt || Date.now();
          const entries = Object.entries(store.appliedClipOps);
          if (entries.length > 600) {
            entries.sort((a, b) => Number(b[1]) - Number(a[1]));
            store.appliedClipOps = Object.fromEntries(entries.slice(0, 500));
          }
        }
        store.clips.unshift(clip);
        for (let i = store.clips.length - 1; i > 0 && store.clips.length > 300; i--) {
          if (!store.clips[i].pinned) store.clips.splice(i, 1);
        }
      });
    } catch (error) {
      removeStoredFile(clip.storedName);
      throw error;
    }
  }

  if (options.dataDir) {
    initStore(options.dataDir);
  } else {
    ensureDirs();
  }
  cleanupExpiredClips();
  cleanupOldMediaTmp();

  const cleanupTimer = setInterval(() => {
    cleanupExpiredClips();
    cleanupOldMediaTmp();
  }, 10 * 60_000);

  const app = express();

  app.disable('x-powered-by');
  app.use(localAccess);
  app.use(express.json({ limit: '5mb' }));

  const sseClients = new Set();
  function broadcast(event, payload) {
    const data = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(data);
      } catch {
        sseClients.delete(res);
      }
    }
  }

  app.get('/api/events', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();
    res.write(`event: connected\ndata: ${JSON.stringify({ at: Date.now() })}\n\n`);

    sseClients.add(res);
    const keepalive = setInterval(() => {
      try {
        res.write(': keepalive\n\n');
      } catch {
        clearInterval(keepalive);
        sseClients.delete(res);
      }
    }, 25_000);

    req.on('close', () => {
      clearInterval(keepalive);
      sseClients.delete(res);
    });
  });

  function saveTextClip(text, { pinned = false, source = 'manual', deduplicateHead = false, opId } = {}) {
    const trimmed = String(text || '').trim();
    if (!trimmed) return { clip: null, deduplicated: false };

    const db = readDb();
    if (deduplicateHead && db.clips[0]?.kind === 'text' && db.clips[0]?.text === trimmed) {
      return { clip: db.clips[0], deduplicated: true };
    }

    const expireDays = Number(db.settings.autoExpireDays) || 7;
    const now = Date.now();
    const clip = {
      id: createId('clip'),
      opId,
      kind: 'text',
      text: trimmed,
      fileName: null,
      storedName: null,
      mimeType: 'text/plain',
      size: Buffer.byteLength(trimmed, 'utf8'),
      createdAt: now,
      expiresAt: now + expireDays * 86_400_000,
      pinned: Boolean(pinned),
      source,
    };

    insertClip(clip);

    broadcast('clips:changed', { at: now });
    broadcast('clip:created', { clip, source });
    return { clip, deduplicated: false };
  }

  function saveImageBufferClip(pngBuffer) {
    if (!pngBuffer || !pngBuffer.length) return null;
    ensureDirs();
    const storedName = `${createId('f')}.png`;
    const fullPath = path.join(getUploadsDir(), storedName);
    fs.writeFileSync(fullPath, pngBuffer);

    const nowDate = new Date();
    const stamp = `${String(nowDate.getHours()).padStart(2, '0')}${String(
      nowDate.getMinutes()
    ).padStart(2, '0')}${String(nowDate.getSeconds()).padStart(2, '0')}`;
    const db = readDb();
    const expireDays = Number(db.settings.autoExpireDays) || 7;
    const now = Date.now();
    const clip = {
      id: createId('clip'),
      kind: 'image',
      text: '',
      fileName: `剪贴板图片_${stamp}.png`,
      storedName,
      mimeType: 'image/png',
      size: pngBuffer.length,
      createdAt: now,
      expiresAt: now + expireDays * 86_400_000,
      pinned: false,
      source: 'pc-auto',
    };

    insertClip(clip);

    broadcast('clips:changed', { at: now });
    broadcast('clip:created', { clip, source: 'pc-auto' });
    return clip;
  }

  const MIME_BY_EXT = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.bmp': 'image/bmp',
    '.avif': 'image/avif',
    '.heic': 'image/heic',
    '.heif': 'image/heif',
    '.mp4': 'video/mp4',
    '.mov': 'video/quicktime',
    '.mkv': 'video/x-matroska',
    '.webm': 'video/webm',
    '.mp3': 'audio/mpeg',
    '.m4a': 'audio/mp4',
    '.wav': 'audio/wav',
    '.pdf': 'application/pdf',
    '.txt': 'text/plain',
    '.md': 'text/markdown',
    '.zip': 'application/zip',
    '.json': 'application/json',
  };
  const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.avif', '.heic', '.heif']);

  async function saveLocalFileClip(filePath, { source = 'pc-dock' } = {}) {
    if (!filePath || typeof filePath !== 'string') return null;
    const stat = await fs.promises.lstat(filePath).catch(() => null);
    if (!stat?.isFile()) return null;

    ensureDirs();
    const fileName = path.basename(filePath);
    const ext = path.extname(fileName).toLowerCase();
    const safeExt = /^[.a-z0-9]{1,12}$/.test(ext) ? ext : '';
    const storedName = `${createId('f')}${safeExt}`;
    const targetPath = path.join(getUploadsDir(), storedName);
    await fs.promises.copyFile(filePath, targetPath, fs.constants.COPYFILE_EXCL);

    const db = readDb();
    const expireDays = Number(db.settings.autoExpireDays) || 7;
    const now = Date.now();
    const kind = IMAGE_EXTS.has(ext) ? 'image' : 'file';
    const clip = {
      id: createId('clip'),
      kind,
      text: '',
      fileName,
      storedName,
      mimeType: MIME_BY_EXT[ext] || (kind === 'image' ? 'image/png' : 'application/octet-stream'),
      size: stat.size,
      createdAt: now,
      expiresAt: now + expireDays * 86_400_000,
      pinned: false,
      source,
    };

    insertClip(clip);

    broadcast('clips:changed', { at: now });
    broadcast('clip:created', { clip, source });
    return clip;
  }

  function updateSettings(patch = {}) {
    const body = patch && typeof patch === 'object' ? patch : {};
    let updated = null;
    mutateDb((db) => {
      updated = db.settings = normalizeSettings(body, db.settings);
    });
    broadcast('settings:changed', { settings: updated });
    onSettingsChanged?.(updated);
    return updated;
  }

  function desktopClips(clips) {
    return clips.map(clip => clip.kind === 'image' && clip.storedName
      ? { ...clip, thumbnail: pathToFileURL(path.join(getUploadsDir(), path.basename(clip.storedName))).href }
      : clip);
  }

  function getDockSnapshot() {
    const db = readDb();
    const today = getLocalDateKey();
    const waterRem = db.reminders.find((r) => r.enabled && r.type === 'water');
    const pendingMeds = [];
    for (const rem of db.reminders) {
      if (!rem.enabled || rem.type !== 'med') continue;
      for (const time of rem.times || []) {
        const slotKey = `${today}|${time}`;
        if (!rem.checkins?.[slotKey]) {
          pendingMeds.push({ reminderId: rem.id, title: rem.title, time, slotKey });
        }
      }
    }
    pendingMeds.sort((a, b) => String(a.time).localeCompare(String(b.time)));
    return {
      settings: db.settings,
      clips: desktopClips(db.clips.slice(0, 6)),
      waterToday: db.waterLogs?.[today] || 0,
      waterGoal: Number(waterRem?.dailyGoal) || 8,
      pendingMeds: pendingMeds.slice(0, 3),
    };
  }

  const reminders = reminderService({ broadcast, onReminderResolved });
  const { checkinReminderSlot, logWaterQuick, createQuickReminder } = reminders;
  const ctx = {
    reminders,
    get PORT() { return PORT; },
    options,
    broadcast,
    notifyDesktop,
    onReminderResolved,
    onClipAdded,
    onOpenOnPc,
    onSettingsChanged,
    isLocalRequest,
    insertClip,
    saveTextClip,
    saveImageBufferClip,
    logWaterQuick,
    createQuickReminder,
    updateSettings,
    getDockSnapshot,
    checkinReminderSlot,
    saveLocalFileClip,
  };

  for (const register of ROUTE_MODULES) {
    register(app, ctx);
  }

  if (fs.existsSync(DIST_DIR)) {
    app.use(express.static(DIST_DIR));
    app.get('/{*splat}', (req, res, next) => {
      if (
        req.path.startsWith('/api/') ||
        req.path.startsWith('/uploads/') ||
        req.path.startsWith('/downloads/')
      ) {
        return next();
      }
      res.sendFile(path.join(DIST_DIR, 'index.html'));
    });
  }

  const server = await new Promise((resolve, reject) => {
    const s = app.listen(PORT, options.isolated ? '127.0.0.1' : '0.0.0.0', () => resolve(s));
    s.once('error', err => { clearInterval(cleanupTimer); reject(err); });
  });

  PORT = server.address().port;
  let mdns;
  if (!options.isolated) {
    const net = await getNetworkSnapshot(PORT);
    console.log(`懒人工具箱已启动 · http://localhost:${PORT} · ${net.selectedUrl}`);
    mdns = startMdnsBroadcaster({ port: PORT, getSelectedIp: () => net.selectedIp });
  }
  const stopScheduler = startScheduler({ broadcast, onNativeNotify: notifyDesktop });

  const db = readDb();
  if (!options.isolated) resolveSoftwareList(db.software, { force: false })
    .then((software) => broadcast('software:updated', { software }))
    .catch(() => {});

  return {
    server,
    port: PORT,
    getLanUrl: async () => (await getNetworkSnapshot(PORT)).selectedUrl,
    normalizeDockSettings,
    DEFAULT_DOCK_SETTINGS,
    getSettings: () => readDb().settings,
    getClips: () => readDb().clips,
    getDesktopClips: () => desktopClips(readDb().clips),
    getUploadsDir: () => getUploadsDir(),
    logWaterQuick,
    createQuickReminder,
    updateSettings,
    getDockSnapshot,
    checkinReminderSlot,
    saveTextClip,
    saveLocalFileClip,
    togglePinClip: (id, pinned) => {
      let updated = null;
      mutateDb((store) => {
        const clip = store.clips.find((c) => c.id === id);
        if (!clip) return;
        clip.pinned = Boolean(pinned);
        updated = clip;
      });
      if (updated) broadcast('clips:changed', { at: Date.now() });
      return updated;
    },
    deleteClipById: (id) => {
      let removed = null;
      mutateDb((store) => {
        const idx = store.clips.findIndex((c) => c.id === id);
        if (idx === -1) return;
        [removed] = store.clips.splice(idx, 1);
      });
      if (removed) broadcast('clips:changed', { at: Date.now() });
      return Boolean(removed);
    },
    ingestDesktopText: (text) => saveTextClip(text, { source: 'pc-auto', deduplicateHead: true }),
    ingestDesktopImage: (pngBuffer) => saveImageBufferClip(pngBuffer),
    stop: async () => {
      clearInterval(cleanupTimer);
      stopScheduler();
      mdns?.stop();
      clearAllMediaTmp();
      for (const res of sseClients) {
        try {
          res.end();
        } catch {
          // ignore
        }
      }
      sseClients.clear();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectRun) {
  startServer().catch((err) => {
    console.error('[server] startup failed:', err);
    process.exit(1);
  });
}
