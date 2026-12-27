import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import {
  createId,
  ensureDirs,
  getMediaTmpDir,
  getUploadsDir,
  mutateDb,
  readDb,
} from '../store.mjs';
import {
  compressVideoFile,
  convertVideoToGif,
  extractAudioFile,
  findFfmpegPath,
  getMediaItem,
} from '../media.mjs';

function fixLatin1Filename(name = '') {
  try {
    const decoded = Buffer.from(name, 'latin1').toString('utf8');
    if (/[\u4e00-\u9fff]/.test(decoded)) return decoded;
    return name;
  } catch {
    return name;
  }
}

export function registerMediaRoutes(app, ctx) {
  const { broadcast, trimClipsStore } = ctx;

  const mediaStorage = multer.diskStorage({
    destination: (_req, _file, cb) => {
      ensureDirs();
      cb(null, getMediaTmpDir());
    },
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').slice(0, 16);
      cb(null, `${createId('src')}${ext.replace(/[^a-zA-Z0-9._-]/g, '')}`);
    },
  });
  const mediaUpload = multer({
    storage: mediaStorage,
    limits: { fileSize: 1024 * 1024 * 1024 },
  });

  app.get('/api/media/capabilities', (_req, res) => {
    res.json({
      ffmpegAvailable: Boolean(findFfmpegPath()),
      formats: ['mp3', 'm4a', 'wav'],
      features: ['audio', 'video-compress', 'gif'],
    });
  });

  app.post('/api/media/extract', mediaUpload.single('file'), async (req, res) => {
    if (!req.file) return res.status(400).json({ error: '未收到音视频文件' });
    const inputPath = req.file.path;
    try {
      const originalName = fixLatin1Filename(req.file.originalname || req.file.filename);
      const format = ['mp3', 'm4a', 'wav'].includes(req.body?.format) ? req.body.format : 'mp3';
      const quality = req.body?.quality === 'high' ? 'high' : 'standard';
      const result = await extractAudioFile({ inputPath, originalName, format, quality });
      res.status(201).json(result);
    } catch (err) {
      res.status(err?.status || 500).json({ error: err?.message || '提取失败' });
    } finally {
      try {
        if (fs.existsSync(inputPath)) fs.unlinkSync(inputPath);
      } catch {
        // ignore
      }
    }
  });

  app.post('/api/media/video-compress', mediaUpload.single('file'), async (req, res) => {
    if (!req.file) return res.status(400).json({ error: '未收到视频文件' });
    const inputPath = req.file.path;
    try {
      const originalName = fixLatin1Filename(req.file.originalname || req.file.filename);
      const preset = ['wechat', 'half', 'remux'].includes(req.body?.preset)
        ? req.body.preset
        : 'wechat';
      const mute = req.body?.mute === '1' || req.body?.mute === 'true' || req.body?.mute === true;
      const result = await compressVideoFile({ inputPath, originalName, preset, mute });
      res.status(201).json(result);
    } catch (err) {
      res.status(err?.status || 500).json({ error: err?.message || '视频处理失败' });
    } finally {
      try {
        if (fs.existsSync(inputPath)) fs.unlinkSync(inputPath);
      } catch {
        // ignore
      }
    }
  });

  app.post('/api/media/gif', mediaUpload.single('file'), async (req, res) => {
    if (!req.file) return res.status(400).json({ error: '未收到视频文件' });
    const inputPath = req.file.path;
    try {
      const originalName = fixLatin1Filename(req.file.originalname || req.file.filename);
      const startSec = Number(req.body?.startSec) || 0;
      const durationSec = Number(req.body?.durationSec) || 5;
      const preset = req.body?.preset === 'hd' ? 'hd' : 'sticker';
      const result = await convertVideoToGif({
        inputPath,
        originalName,
        startSec,
        durationSec,
        preset,
      });
      res.status(201).json(result);
    } catch (err) {
      res.status(err?.status || 500).json({ error: err?.message || '表情包生成失败' });
    } finally {
      try {
        if (fs.existsSync(inputPath)) fs.unlinkSync(inputPath);
      } catch {
        // ignore
      }
    }
  });

  app.get('/api/media/download/:id', (req, res) => {
    const item = getMediaItem(req.params.id);
    if (!item) return res.status(404).send('文件不存在或已过期');
    const encodedName = encodeURIComponent(item.fileName);
    const forceDownload = req.query.download === '1';
    res.setHeader('Content-Type', item.mimeType);
    res.setHeader(
      'Content-Disposition',
      `${forceDownload ? 'attachment' : 'inline'}; filename*=UTF-8''${encodedName}`
    );
    res.sendFile(item.fullPath);
  });

  app.post('/api/media/to-clip/:id', (req, res) => {
    const item = getMediaItem(req.params.id);
    if (!item) return res.status(404).json({ error: '文件不存在或已过期' });

    ensureDirs();
    const storedName = `${createId('f')}.${item.format}`;
    const destPath = path.join(getUploadsDir(), storedName);
    fs.copyFileSync(item.fullPath, destPath);

    const db = readDb();
    const expireDays = Number(db.settings.autoExpireDays) || 7;
    const now = Date.now();
    const clip = {
      id: createId('clip'),
      kind: item.kind === 'image' ? 'image' : 'file',
      text: '',
      fileName: item.fileName,
      storedName,
      mimeType: item.mimeType,
      size: item.size,
      createdAt: now,
      expiresAt: now + expireDays * 86_400_000,
      pinned: false,
      source: 'media-workshop',
    };

    mutateDb((store) => {
      store.clips.unshift(clip);
      trimClipsStore(store);
    });

    broadcast('clips:changed', { at: now });
    broadcast('clip:created', { clip, source: 'media-workshop' });
    res.status(201).json({ clip });
  });
}
