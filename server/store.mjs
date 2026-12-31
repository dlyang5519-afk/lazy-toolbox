import { getDefaultDb, getDefaultSoftwareList, normalizeSettings } from './defaults.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const ROOT_DIR = path.resolve(__dirname, '..');
let activeDataDir = process.env.LAZYBOX_DATA_DIR
  ? path.resolve(process.env.LAZYBOX_DATA_DIR)
  : path.join(ROOT_DIR, 'data');

export function getDataDir() {
  return activeDataDir;
}

export function getUploadsDir() {
  return path.join(activeDataDir, 'uploads');
}

export function getMediaTmpDir() {
  return path.join(activeDataDir, 'media-tmp');
}

export function getDbPath() {
  return path.join(activeDataDir, 'db.json');
}

export function initStore(customDataDir) {
  if (customDataDir) {
    activeDataDir = path.resolve(customDataDir);
    cachedDb = null;
  }
  ensureDirs();
}

export function ensureDirs() {
  fs.mkdirSync(getDataDir(), { recursive: true });
  fs.mkdirSync(getUploadsDir(), { recursive: true });
  fs.mkdirSync(getMediaTmpDir(), { recursive: true });
}

export function createId(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

export { getLocalDateKey, getLocalTimeHM } from './schedule.mjs';

let cachedDb = null;

function normalizeDb(raw) {
  const defaults = getDefaultDb();
  const dismissedBuiltinSoftwareIds = Array.isArray(raw?.dismissedBuiltinSoftwareIds)
    ? raw.dismissedBuiltinSoftwareIds
    : [];
  const software =
    Array.isArray(raw?.software) && raw.software.length > 0
      ? [...raw.software]
      : [...defaults.software];

  // Idempotently append newly added builtin software unless the user explicitly dismissed it
  const existingIds = new Set(software.map((item) => item?.id).filter(Boolean));
  const dismissedSet = new Set(dismissedBuiltinSoftwareIds);
  for (const builtinItem of getDefaultSoftwareList()) {
    if (!existingIds.has(builtinItem.id) && !dismissedSet.has(builtinItem.id)) {
      software.push(builtinItem);
      existingIds.add(builtinItem.id);
    }
  }

  const db = {
    reminders: Array.isArray(raw?.reminders) ? raw.reminders : defaults.reminders,
    waterLogs: raw?.waterLogs && typeof raw.waterLogs === 'object' ? raw.waterLogs : {},
    clips: Array.isArray(raw?.clips) ? raw.clips.filter(c => c && typeof c === 'object') : [],
    software,
    dismissedBuiltinSoftwareIds,
    settings: normalizeSettings(raw?.settings),
    appliedActions: raw?.appliedActions || {},
    appliedClipOps: raw?.appliedClipOps && typeof raw.appliedClipOps === 'object' ? raw.appliedClipOps : {},
    deletedReminders: raw?.deletedReminders || {},
    revision: Number(raw?.revision) || 0,
  };
  return db;
}

// A burst of unrelated gestures should not repeatedly encode the same large
// immutable text. Cache bytes only for the burst, never a second resident DB.
let hotClips, budget;
function writeContents(fd, db) {
  if (!db.clips?.some?.(c => c.text?.length > 8192)) return fs.writeFileSync(fd, JSON.stringify(db));
  if (!hotClips) {
    hotClips = new WeakMap();
    budget = 16 * 1024 * 1024;
    setTimeout(() => { hotClips = null; }, 3000).unref();
  }
  const { clips, ...fields } = db;
  const head = JSON.stringify(fields).slice(0,-1);
  const parts = [Buffer.from(head + (head === '{' ? '' : ',') + '"clips":[')];
  for (const clip of clips) {
    let encoded = hotClips.get(clip);
    if (!encoded) {
      encoded = Buffer.from(JSON.stringify(clip) + ',');
      if (encoded.length > 8192 && encoded.length <= budget) {
        hotClips.set(clip, encoded);
        budget -= encoded.length;
      }
    }
    parts.push(encoded);
  }
  parts[parts.length-1] = parts.at(-1).subarray(0,-1);
  parts.push(Buffer.from(']}'));
  // Writev can complete only part of a vector (e.g. many pinned clips).
  const written = fs.writevSync(fd, parts);
  let offset = written;
  for (const part of parts) {
    if (offset < part.length) fs.writeFileSync(fd, part.subarray(Math.max(0,offset)));
    offset -= part.length;
  }
}

export function writeJsonAtomic(dbPath, db) {
  const tmpPath = `${dbPath}.${process.pid}.${Date.now()}.tmp`;
  let owned = false;
  try {
    const fd = fs.openSync(tmpPath, 'wx');
    owned = true;
    try { writeContents(fd, db); }
    finally { fs.closeSync(fd); }
    for (let attempt = 0; ; attempt++) {
      try {
        fs.renameSync(tmpPath, dbPath);
        return;
      } catch (err) {
        if (attempt >= 4 || !['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) throw err;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2 ** (attempt + 1));
      }
    }
  } catch (err) {
    if (owned) try { fs.unlinkSync(tmpPath); } catch {}
    throw err;
  }
}

function writeDbAtomic(db) {
  writeJsonAtomic(getDbPath(), db);
  cachedDb = db;
}

export function readDb() {
  if (cachedDb) return cachedDb;
  ensureDirs();
  const dbPath = getDbPath();
  if (!fs.existsSync(dbPath)) {
    const initial = getDefaultDb();
    writeDbAtomic(initial);
    return initial;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
    cachedDb = normalizeDb(parsed);
    return cachedDb;
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
    console.error('[store] db.json parse failed, backing up and recreating:', err);
    fs.copyFileSync(dbPath, `${dbPath}.corrupt.${Date.now()}.bak`);
    const initial = getDefaultDb();
    writeDbAtomic(initial);
    return initial;
  }
}

const reminderListeners = new Set();
export function onRemindersChanged(fn) {
  reminderListeners.add(fn);
  return () => reminderListeners.delete(fn);
}

export function mutateDb(mutator, fields) {
  const previous = readDb();
  // Scoped callers never mutate outside their declared sections. The default
  // remains a deep copy for general transactions, tests and migrations.
  const db = fields ? { ...previous } : structuredClone(previous);
  if (fields) for (const key of fields) db[key] = structuredClone(previous[key]);
  const result = mutator(db);
  if (result !== false) {
    writeDbAtomic(db);
    // Never unlink an attachment before its removal has been committed.
    if (db.clips !== previous.clips) {
      const retained = new Set(db.clips.map(c => c.storedName));
      for (const clip of previous.clips) {
        if (clip.storedName && !retained.has(clip.storedName)) removeStoredFile(clip.storedName);
      }
    }
    if (db.reminders !== previous.reminders) {
      for (const wake of reminderListeners) {
        try { wake(); } catch (err) { console.warn('[store] reminder listener:',err.message); }
      }
    }
  }
  return result;
}

export function removeStoredFile(storedName) {
  if (typeof storedName !== 'string' || !storedName || storedName !== path.basename(storedName)) return;
  const fullPath = path.join(getUploadsDir(), storedName);
  try {
    if (fs.existsSync(fullPath)) {
      fs.unlinkSync(fullPath);
    }
  } catch (err) {
    console.error('[store] failed to unlink file:', fullPath, err.message);
  }
}

export function cleanupExpiredClips() {
  const now = Date.now();
  const expired = readDb().clips.filter(c => !c.pinned && c.expiresAt && c.expiresAt <= now);
  if (!expired.length) return 0;
  const ids = new Set(expired.map(c => c.id));
  mutateDb(db => { db.clips = db.clips.filter(c => !ids.has(c.id)); }, []);
  return expired.length;
}
