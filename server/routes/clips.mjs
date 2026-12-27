import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import {
  cleanupExpiredClips,
  createId,
  ensureDirs,
  getUploadsDir,
  mutateDb,
  readDb,
  removeStoredFile,
} from '../store.mjs';

function fixLatin1Filename(name = '') {
  try {
    const decoded = Buffer.from(name, 'latin1').toString('utf8');
    if (/[\u4e00-\u9fff]/.test(decoded)) return decoded;
    return name;
  } catch {
    return name;
  }
}

function extractFirstCleanHttpUrl(rawText = '') {
  const match = String(rawText).match(/https?:\/\/[^\s"'<>]+/i);
  if (!match) return null;
  let candidate = match[0].replace(/[),.;:!?，。；：！？】）]+$/g, '');
  try {
    const u = new URL(candidate);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const dropKeys = [
      'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
      'spm', 'spm_id_from', 'from', 'share_source', 'share_medium', 'share_plat',
      'vd_source', 'buvid', 'fbclid', 'gclid',
    ];
    for (const k of dropKeys) u.searchParams.delete(k);
    return u.toString();
  } catch {
    return null;
  }
}

export function registerClipRoutes(app, ctx) {
  const {
    broadcast,
    isLocalRequest,
    onClipAdded,
    onOpenOnPc,
    saveTextClip,
    trimClipsStore,
  } = ctx;

  const storage = multer.diskStorage({
    destination: (_req, _file, cb) => {
      ensureDirs();
      cb(null, getUploadsDir());
    },
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').slice(0, 16);
      cb(null, `${createId('f')}${ext.replace(/[^a-zA-Z0-9._-]/g, '')}`);
    },
  });
  const upload = multer({
    storage,
    limits: { fileSize: 200 * 1024 * 1024 },
  });

  app.get('/api/clips', (_req, res) => {
    cleanupExpiredClips();
    const db = readDb();
    res.json({ clips: db.clips });
  });

  app.post('/api/clips/text', (req, res) => {
    const text = String(req.body?.text || '').trim();
    if (!text) return res.status(400).json({ error: '内容不能为空' });

    const source = String(req.body?.source || 'manual');
    const openOnPc = Boolean(req.body?.openOnPc);
    const { clip, deduplicated } = saveTextClip(text, {
      pinned: Boolean(req.body?.pinned),
      source,
      deduplicateHead: source === 'pc-auto' || source === 'android-auto',
    });

    if (!deduplicated) {
      onClipAdded?.(clip, { source, isLocal: isLocalRequest(req) });
    }

    let openedUrl = null;
    if (openOnPc) {
      const cleanUrl = extractFirstCleanHttpUrl(text);
      if (cleanUrl) {
        openedUrl = cleanUrl;
        onOpenOnPc?.(cleanUrl);
      }
    }

    res.status(deduplicated ? 200 : 201).json({ clip, deduplicated, openedUrl });
  });

  app.post('/api/clips/upload', upload.single('file'), (req, res) => {
    if (!req.file) return res.status(400).json({ error: '未收到文件' });

    const db = readDb();
    const expireDays = Number(db.settings.autoExpireDays) || 7;
    const now = Date.now();
    const source = String(req.body?.source || 'manual');
    const originalName = fixLatin1Filename(req.file.originalname || req.file.filename);
    const mime = req.file.mimetype || 'application/octet-stream';
    const isImage =
      mime.startsWith('image/') ||
      /\.(png|jpe?g|webp|gif|bmp|svg|heic|avif)$/i.test(originalName);

    const clip = {
      id: createId('clip'),
      kind: isImage ? 'image' : 'file',
      text: String(req.body?.caption || '').trim(),
      fileName: originalName,
      storedName: req.file.filename,
      mimeType: mime,
      size: req.file.size,
      createdAt: now,
      expiresAt: now + expireDays * 86_400_000,
      pinned: false,
      source,
    };

    mutateDb((store) => {
      store.clips.unshift(clip);
      trimClipsStore(store);
    });

    broadcast('clips:changed', { at: now });
    broadcast('clip:created', { clip, source });
    onClipAdded?.(clip, { source, isLocal: isLocalRequest(req) });
    res.status(201).json({ clip });
  });

  app.patch('/api/clips/:id', (req, res) => {
    const { id } = req.params;
    let updated = null;
    mutateDb((db) => {
      const clip = db.clips.find((c) => c.id === id);
      if (!clip) return;
      if (req.body?.pinned !== undefined) {
        clip.pinned = Boolean(req.body.pinned);
      }
      if (typeof req.body?.text === 'string' && clip.kind === 'text') {
        clip.text = req.body.text.trim();
        clip.size = Buffer.byteLength(clip.text, 'utf8');
      }
      updated = clip;
    });
    if (!updated) return res.status(404).json({ error: '条目不存在' });
    broadcast('clips:changed', { at: Date.now() });
    res.json({ clip: updated });
  });

  app.delete('/api/clips/:id', (req, res) => {
    const { id } = req.params;
    let removed = null;
    mutateDb((db) => {
      const idx = db.clips.findIndex((c) => c.id === id);
      if (idx === -1) return;
      [removed] = db.clips.splice(idx, 1);
    });
    if (!removed) return res.status(404).json({ error: '条目不存在' });
    if (removed.storedName) removeStoredFile(removed.storedName);
    broadcast('clips:changed', { at: Date.now() });
    res.json({ ok: true });
  });

  app.delete('/api/clips', (_req, res) => {
    let deleted = 0;
    mutateDb((db) => {
      const keep = [];
      for (const c of db.clips) {
        if (c.pinned) {
          keep.push(c);
        } else {
          if (c.storedName) removeStoredFile(c.storedName);
          deleted += 1;
        }
      }
      db.clips = keep;
    });
    broadcast('clips:changed', { at: Date.now() });
    res.json({ ok: true, deleted });
  });

  app.get('/uploads/:storedName', (req, res) => {
    const safeName = path.basename(req.params.storedName);
    const fullPath = path.join(getUploadsDir(), safeName);
    if (!fs.existsSync(fullPath)) return res.status(404).send('文件不存在或已过期');

    const db = readDb();
    const clip = db.clips.find((c) => c.storedName === safeName);
    const displayName = clip?.fileName || safeName;
    const encodedName = encodeURIComponent(displayName);
    const forceDownload = req.query.download === '1';

    if (clip?.mimeType) {
      res.setHeader('Content-Type', clip.mimeType);
    }
    res.setHeader(
      'Content-Disposition',
      `${forceDownload ? 'attachment' : 'inline'}; filename*=UTF-8''${encodedName}`
    );
    res.sendFile(fullPath);
  });
}
