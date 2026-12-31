import { normalizeSettings, normalizeDockSettings, DEFAULT_DOCK_SETTINGS } from './defaults.mjs';
import { reminderService } from './reminder-service.mjs';
import { mimeFor, writeExclusive } from './clipboard.cjs';
import { drainUploads } from './upload.mjs';
import { createEventStream } from './events.mjs';
import { localAccess } from './access.mjs';
import fs from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import express from 'express';
import {
  ROOT_DIR,
  cleanupExpiredClips,
  createId,
  getLocalDateKey,
  getUploadsDir,
  initStore,
  mutateDb,
  readDb,
  removeStoredFile,
} from './store.mjs';
import { getLanAddresses } from './network.mjs';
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

// One store per JS isolate. A second startup must never retarget live requests,
// including an attempt that subsequently fails to bind its port.
let active = false;
export async function startServer(options = {}) {
  if (active) throw Error('Local service already running');
  active = true;
  try { return await listen(options); }
  catch (err) { active = false; throw err; }
}

async function listen(options) {
  let PORT = options.port === 0 ? 0 : Number(options.port ?? process.env.PORT) || 3838;
  const DIST_DIR = options.distDir ? path.resolve(options.distDir) : path.join(ROOT_DIR, 'dist');
  const { onNativeNotify: notifyDesktop = sendWindowsToast,
    onReminderResolved, onClipAdded, onOpenOnPc, onSettingsChanged } = options;

  function isLocalRequest(req) {
    const addr = req.socket?.remoteAddress || req.ip || '';
    return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
  }

  function insertClip(fields) {
    const now = Date.now();
    const expireDays = Number(readDb().settings.autoExpireDays) || 7;
    const clip = {
      id: createId('clip'), text: '', pinned: false, ...fields,
      createdAt: now, expiresAt: now + expireDays * 86_400_000,
    };
    try {
      mutateDb(store => {
        if (clip.opId) store.appliedClipOps[clip.opId] = now;
        store.clips = [clip, ...store.clips];
        for (let i = store.clips.length - 1; i > 0 && store.clips.length > 300; i--) {
          if (!store.clips[i].pinned) store.clips.splice(i, 1);
        }
      }, clip.opId ? ['appliedClipOps'] : []);
    } catch (error) {
      removeStoredFile(clip.storedName);
      throw error;
    }
    broadcast('clips:changed', { at: now });
    broadcast('clip:created', { clip, source: clip.source });
    return clip;
  }

  initStore(options.dataDir);
  function maintain() {
    try { cleanupExpiredClips(); }
    catch (err) { console.warn('[store] expiry:', err.message); }
    return cleanupOldMediaTmp().catch(err => console.warn('[media] cleanup:', err.message));
  }
  readDb(); // A failed initial load must not leave a listener behind.
  await maintain();

  const app = express();

  app.disable('x-powered-by');
  app.use(localAccess);
  app.use(express.json({ limit: '5mb' }));

  const events = createEventStream(id => readDb().clips.find(clip => clip.id === id));
  const { broadcast } = events;
  app.get('/api/events', events.connect);

  function saveTextClip(text, { pinned = false, source = 'manual', deduplicateHead = false, opId } = {}) {
    const trimmed = String(text || '').trim();
    if (!trimmed) return { clip: null, deduplicated: false };

    const db = readDb();
    if (deduplicateHead && db.clips[0]?.kind === 'text' && db.clips[0]?.text === trimmed) {
      if (opId && !Object.hasOwn(db.appliedClipOps, opId)) {
        mutateDb(store => { store.appliedClipOps[opId] = Date.now(); }, ['appliedClipOps']);
      }
      return { clip: db.clips[0], deduplicated: true };
    }

    const clip = insertClip({
      opId, kind: 'text', text: trimmed, fileName: null, storedName: null,
      mimeType: 'text/plain', size: Buffer.byteLength(trimmed), pinned: Boolean(pinned), source,
    });
    return { clip, deduplicated: false };
  }

  async function saveImageBufferClip(pngBuffer) {
    if (!pngBuffer || !pngBuffer.length) return null;
    const storedName = `${createId('f')}.png`;
    const fullPath = path.join(getUploadsDir(), storedName);
    await writeExclusive(fullPath, pngBuffer);
    const nowDate = new Date();
    const stamp = `${String(nowDate.getHours()).padStart(2, '0')}${String(
      nowDate.getMinutes()
    ).padStart(2, '0')}${String(nowDate.getSeconds()).padStart(2, '0')}`;
    return finishFile(storedName, `剪贴板图片_${stamp}.png`, pngBuffer.length, 'pc-auto');
  }

  async function saveLocalFileClip(filePath, { source = 'pc-dock' } = {}) {
    if (!filePath || typeof filePath !== 'string') return null;
    const stat = await fs.promises.lstat(filePath).catch(() => null);
    if (!stat?.isFile()) return null;

    const fileName = path.basename(filePath);
    const ext = path.extname(fileName).toLowerCase();
    const safeExt = /^[.a-z0-9]{1,12}$/.test(ext) ? ext : '';
    const storedName = `${createId('f')}${safeExt}`;
    const targetPath = path.join(getUploadsDir(), storedName);
    await fs.promises.copyFile(filePath, targetPath, fs.constants.COPYFILE_EXCL);

    return finishFile(storedName, fileName, stat.size, source);
  }

  function finishFile(storedName, fileName, size, source) {
    const mimeType = mimeFor(fileName);
    const kind = mimeType.startsWith('image/') ? 'image' : 'file';
    return insertClip({ kind, fileName, storedName, mimeType, size, source });
  }

  function updateSettings(patch = {}) {
    const body = patch && typeof patch === 'object' ? patch : {};
    const current = readDb().settings;
    const updated = normalizeSettings(body, current);
    if (isDeepStrictEqual(current, updated)) return current;
    mutateDb(db => { db.settings = updated; }, []);
    broadcast('settings:changed', { settings: updated });
    onSettingsChanged?.(updated);
    return updated;
  }

  function editClip(id, patch) {
    const clips = readDb().clips;
    const index = clips.findIndex(c => c.id === id);
    const clip = clips[index];
    if (!clip) return null;
    let updated;
    if (patch) {
      const pinned = patch.pinned === undefined ? clip.pinned : Boolean(patch.pinned);
      const text = clip.kind === 'text' && typeof patch.text === 'string' ? patch.text.trim() : clip.text;
      if (pinned === clip.pinned && text === clip.text) return clip;
      updated = { ...clip, pinned, text };
      if (text !== clip.text) updated.size = Buffer.byteLength(text);
    }
    mutateDb(db => { db.clips = updated ? clips.with(index, updated) : clips.toSpliced(index, 1); }, []);
    broadcast('clips:changed', { at: Date.now() });
    return updated || clip;
  }

  function desktopClips(clips) {
    return clips.map(clip => clip.kind === 'image' && typeof clip.storedName === 'string' && clip.storedName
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
    eventVersion: events.version,
    reminders,
    get PORT() { return PORT; },
    options, broadcast, notifyDesktop, onClipAdded, onOpenOnPc,
    isLocalRequest, insertClip, saveTextClip, editClip, updateSettings,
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

  app.use((err, req, res, next) => {
    if (!req.aborted && !res.destroyed) next(err);
  });
  const server = await new Promise((resolve, reject) => {
    const s = app.listen(PORT, options.isolated ? '127.0.0.1' : '0.0.0.0', () => resolve(s));
    s.once('error', reject);
  });

  const cleanupTimer = setInterval(maintain, 10 * 60_000);
  PORT = server.address().port;
  const lanUrl = () => getLanAddresses(PORT)[0]?.url || 'http://127.0.0.1:' + PORT;
  let mdns;
  if (!options.isolated) {
    console.log(`懒人工具箱已启动 · http://localhost:${PORT} · ${lanUrl()}`);
    mdns = startMdnsBroadcaster({ port: PORT, native: options.watchNetwork });
  }
  const stopScheduler = startScheduler({ broadcast, onNativeNotify: notifyDesktop });

  const db = readDb();
  if (!options.isolated) resolveSoftwareList(db.software, { force: false })
    .then((software) => broadcast('software:updated', { software }))
    .catch(() => {});

  const pending = new Set();
  let closing;
  const track = fn => (...args) => {
    if (closing) return Promise.reject(Error('Service closing'));
    const task = fn(...args).finally(() => pending.delete(task));
    pending.add(task);
    return task;
  };
  async function shutdown() {
    clearInterval(cleanupTimer);
    stopScheduler();
    mdns?.stop();
    const closed = new Promise(resolve => server.close(resolve));
    events.close();
    const force = setTimeout(() => server.closeAllConnections(), 2000);
    await closed;
    clearTimeout(force);
    await drainUploads();
    await Promise.allSettled(pending);
    await clearAllMediaTmp();
  }

  const handle = {
    getLanUrl: lanUrl,
    getSettings: () => readDb().settings,
    getClips: () => readDb().clips,
    getClip: id => readDb().clips.find(c => id ? c.id === id : c.kind === 'image' && c.storedName),
    getClipsById(ids) {
      const clips = new Map(readDb().clips.map(c => [c.id,c]));
      return ids.map(id => clips.get(id)).filter(Boolean);
    },
    getDesktopClips: () => desktopClips(readDb().clips),
    getUploadsDir: () => getUploadsDir(),
    logWaterQuick,
    createQuickReminder,
    updateSettings,
    getDockSnapshot,
    checkinReminderSlot,
    saveTextClip,
    maintain,
    togglePinClip: (id, pinned) => editClip(id, { pinned }),
    deleteClipById: id => !!editClip(id, null),
    ingestDesktopText: (text) => saveTextClip(text, { source: 'pc-auto', deduplicateHead: true }),
    wake: () => { stopScheduler.wake(); mdns?.refresh(true); },
    networkChanged: () => mdns?.refresh(true),
  };
  for (const [name, method] of Object.entries(handle)) {
    handle[name] = (...args) => {
      if (closing) throw Error('Service closing');
      return method(...args);
    };
  }
  return {
    ...handle, server, port:PORT, normalizeDockSettings, DEFAULT_DOCK_SETTINGS,
    saveLocalFileClip: track(saveLocalFileClip),
    ingestDesktopImage: track(saveImageBufferClip),
    stop: () => closing ||= shutdown().finally(() => { active = false; }),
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
