import fs from 'node:fs';
import path from 'node:path';
import { singleUpload, sendStoredFile } from '../upload.mjs';
import { cleanUrl } from '../clipboard.cjs';
import { validId } from '../protocol.mjs';
import {
  cleanupExpiredClips,
  getUploadsDir,
  mutateDb,
  readDb,
} from '../store.mjs';

function extractFirstCleanHttpUrl(rawText = '') {
  const match = String(rawText).match(/https?:\/\/[^\s"'<>]+/i);
  if (!match) return null;
  const candidate = match[0].replace(/[),.;:!?，。；：！？】）]+$/g, '');
  try {
    return cleanUrl(candidate);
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
    insertClip, editClip,
  } = ctx;

  app.get('/api/clips', (_req, res) => {
    cleanupExpiredClips();
    const db = readDb();
    res.json({ clips: db.clips });
  });

  function lookupClipOp(req) {
    const opId = req.body?.opId;
    if (!validId(opId)) return null;
    const db = readDb();
    const existing = db.clips.find((clip) => clip.opId === opId);
    if (existing) return { clip: existing, deduplicated: true, deleted: false };
    if (db.appliedClipOps && Object.hasOwn(db.appliedClipOps, opId)) {
      return { clip: null, deduplicated: true, deleted: true };
    }
    return null;
  }

  app.post('/api/clips/receipt', (req, res) => {
    const receipt = lookupClipOp(req);
    if (!receipt) return res.sendStatus(404);
    res.json({ ...receipt, opId: req.body.opId });
  });

  app.post('/api/clips/text', (req, res) => {
    const prev = lookupClipOp(req);
    if (prev) return res.json(prev);
    const text = String(req.body?.text || '').trim();
    if (!text) return res.status(400).json({ error: '内容不能为空' });

    const source = String(req.body?.source || 'manual');
    const openOnPc = Boolean(req.body?.openOnPc);
    const { clip, deduplicated } = saveTextClip(text, {
      opId: validId(req.body?.opId) ? req.body.opId : undefined,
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

  // An opId before the file allows draining a retry without touching disk.
  // Recheck after parsing for concurrent requests and older, file-first clients.
  const upload = singleUpload(getUploadsDir, 'f', 200, { skip: lookupClipOp });
  app.post('/api/clips/upload', upload, async (req, res) => {
    const prev = (req.file || req.skippedUpload) && lookupClipOp(req);
    if (prev) {
      if (req.file) await fs.promises.unlink(req.file.path);
      return res.json(prev);
    }
    if (!req.file) return res.status(400).json({ error: '未收到文件' });
    const source = String(req.body?.source || 'manual');
    const originalName = req.file.originalname || req.file.filename;
    const mime = req.file.mimetype || 'application/octet-stream';
    const isImage = /^image\/(png|jpeg|gif|webp|bmp|avif|heic|heif)$/i.test(mime) ||
      /\.(png|jpe?g|webp|gif|bmp|heic|heif|avif)$/i.test(originalName);

    const clip = insertClip({
      opId: validId(req.body?.opId) ? req.body.opId : undefined,
      kind: isImage ? 'image' : 'file',
      text: String(req.body?.caption || '').trim(),
      fileName: originalName,
      storedName: req.file.filename,
      mimeType: mime,
      size: req.file.size,
      source,
    });
    onClipAdded?.(clip, { source, isLocal: isLocalRequest(req) });
    res.status(201).json({ clip });
  });

  app.patch('/api/clips/:id', (req, res) => {
    const clip = editClip(req.params.id, req.body || {});
    if (!clip) return res.status(404).json({ error: '条目不存在' });
    res.json({ clip });
  });

  app.delete('/api/clips/:id', (req, res) => {
    if (!editClip(req.params.id, null)) return res.status(404).json({ error: '条目不存在' });
    res.json({ ok: true });
  });

  app.delete('/api/clips', (_req, res) => {
    const clips = readDb().clips;
    const keep = clips.filter(c => c.pinned);
    const deleted = clips.length - keep.length;
    if (deleted) {
      mutateDb(db => { db.clips = keep; }, []);
      broadcast('clips:changed', { at: Date.now() });
    }
    res.json({ ok: true, deleted });
  });

  app.get('/uploads/:storedName', (req, res, next) => {
    const safeName = path.basename(req.params.storedName);
    const fullPath = path.join(getUploadsDir(), safeName);
    if (safeName !== req.params.storedName) return res.status(404).send('文件不存在或已过期');

    const db = readDb();
    const clip = db.clips.find((c) => c.storedName === safeName);
    if (!clip) return res.status(404).send('文件不存在或已过期');
    const displayName = clip.fileName || safeName;
    const mime = String(clip.mimeType || '').toLowerCase();
    const preview = !/\.(svgz?|html?|xhtml|xml|mht|js|css)$/i.test(displayName) && /^(?:image\/(?:png|jpeg|gif|webp|bmp|avif|heic|heif)|audio\/(?:mpeg|wav|ogg|mp4|webm)|video\/(?:mp4|webm|quicktime|ogg)|application\/pdf|text\/plain)$/.test(mime);
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    sendStoredFile(req, res, next, fullPath, displayName, mime, preview);
  });
}
