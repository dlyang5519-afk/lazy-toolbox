import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream';
import multer from 'multer';
import { createId } from './store.mjs';

const uploads = new Set();
export const drainUploads = () => Promise.allSettled(uploads);

export function sendStoredFile(req, res, next, fullPath, fileName, mimeType, preview = true) {
  const disposition = req.query.download === '1' || !preview ? 'attachment' : 'inline';
  res.setHeader('Content-Type', preview ? mimeType : 'application/octet-stream');
  res.setHeader('Content-Disposition', `${disposition}; filename*=UTF-8''${encodeURIComponent(fileName.toWellFormed())}`);
  res.sendFile(fullPath, err => {
    if (!err || res.destroyed) return;
    if (res.headersSent || err.code !== 'ENOENT') return next(err);
    res.removeHeader('Content-Disposition');
    res.removeHeader('Content-Type');
    res.status(404).send('文件不存在或已过期');
  });
}

// Multer cleans up completed files on a multipart error. Its storage engine
// owns the partial file until the stream closes, including ENOSPC and aborts.
export function singleUpload(getDir, prefix, maxMiB, { skip, active } = {}) {
  const upload = multer({
    limits: { fileSize: maxMiB * 1024 * 1024, files: 1, fields: 8, fieldNameSize: 64, fieldNestingDepth: 0 },
    defParamCharset: 'utf8',
    fileFilter(req, _file, cb) {
      try { req.skippedUpload = !!skip?.(req); }
      catch (err) { return cb(err); }
      cb(null, !req.skippedUpload);
    },
    storage: {
      _handleFile(req, file, cb) {
        const ext = path.extname(file.originalname).slice(0, 16).replace(/[^a-zA-Z0-9._-]/g, '');
        const filename = createId(prefix) + ext;
        const destination = getDir();
        const target = path.join(destination, filename);
        req.uploadPath = target;
        active?.add(target);
        fs.mkdir(destination, { recursive: true }, err => {
          if (err || file.stream.destroyed) return cb(err || new multer.MulterError('STREAM_DESTROYED'));
          const out = fs.createWriteStream(target, { flags: 'wx', highWaterMark: 256 * 1024 });
          let created = false;
          out.once('open', () => { created = true; });
          pipeline(file.stream, out, error => {
            if (!error) return cb(null, { path: target, filename, size: out.bytesWritten });
            if (!created) return cb(error);
            fs.unlink(target, () => cb(error));
          });
        });
      },
      _removeFile(_req, file, cb) { fs.unlink(file.path, cb); },
    },
  }).single('file');

  return async (req, res, next) => {
    // A fully received body may still be flushing after the peer disconnects.
    const task = new Promise(resolve => upload(req, res, resolve));
    uploads.add(task);
    let err;
    try { err = await task; }
    finally {
      uploads.delete(task);
      active?.delete(req.uploadPath);
    }
    if (!err) return next();
    if (res.destroyed) return;
    const status = err.code === 'LIMIT_FILE_SIZE' ? 413 :
      err instanceof multer.MulterError || !err.code ? 400 : 500;
    res.sendStatus(status);
  };
}
