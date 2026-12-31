import fs from 'node:fs/promises';
import path from 'node:path';
import { createId, getMediaTmpDir, getUploadsDir } from '../store.mjs';
import { singleUpload, sendStoredFile } from '../upload.mjs';
import {
  activeMedia,
  compressVideoFile,
  convertVideoToGif,
  extractAudioFile,
  findFfmpegPath,
  getMediaItem,
  mediaJob,
} from '../media.mjs';

export function registerMediaRoutes(app, { insertClip }) {
  app.get('/api/media/capabilities', async (_req, res) => {
    res.json({
      ffmpegAvailable: Boolean(await findFfmpegPath()),
      formats: ['mp3', 'm4a', 'wav'],
      features: ['audio', 'video-compress', 'gif'],
    });
  });

  const upload = singleUpload(getMediaTmpDir, 'src', 1024, { active: activeMedia });
  function route(name, convert, missing, failure) {
    app.post('/api/media/' + name, upload, mediaJob(async (req, res) => {
      if (!req.file) return res.status(400).json({ error: missing });
      const controller = new AbortController();
      const cancel = () => controller.abort();
      res.once('close', cancel);
      const { path: inputPath, originalname: originalName } = req.file;
      let result, error;
      try {
        if (res.destroyed) return;
        result = await convert({ ...req.body, inputPath, originalName, signal: controller.signal });
      } catch (err) {
        error = err;
      } finally {
        res.off('close', cancel);
        await fs.unlink(inputPath).catch(() => {});
      }
      if (res.destroyed) return;
      if (error) return res.status(error.status || 500).json({ error: error.message || failure });
      res.status(201).json(result);
    }));
  }

  route('extract', extractAudioFile, '未收到音视频文件', '提取失败');
  route('video-compress', compressVideoFile, '未收到视频文件', '视频处理失败');
  route('gif', convertVideoToGif, '未收到视频文件', '表情包生成失败');

  app.get('/api/media/download/:id', (req, res, next) => {
    const item = getMediaItem(req.params.id);
    if (!item) return res.status(404).send('文件不存在或已过期');
    item.readers++;
    res.once('close', () => item.readers--);
    sendStoredFile(req, res, next, item.fullPath, item.fileName, item.mimeType);
  });

  app.post('/api/media/to-clip/:id', mediaJob(async (req, res) => {
    const item = getMediaItem(req.params.id);
    if (!item) return res.status(404).json({ error: '文件不存在或已过期' });
    const storedName = createId('f') + '.' + item.format;
    const destPath = path.join(getUploadsDir(), storedName);
    item.readers++;
    try {
      await fs.mkdir(getUploadsDir(), { recursive: true });
      await fs.copyFile(item.fullPath, destPath, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
    } catch (err) {
      if (err.code === 'ENOENT') return res.status(404).json({ error: '文件不存在或已过期' });
      throw err;
    } finally {
      item.readers--;
    }

    const { kind, fileName, mimeType, size } = item;
    const clip = insertClip({ kind, fileName, storedName, mimeType, size, source: 'media-workshop' });
    res.status(201).json({ clip });
  }));
}
