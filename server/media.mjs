import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { ROOT_DIR, createId, ensureDirs, getMediaTmpDir } from './store.mjs';

const FORMAT_META = {
  mp3: { ext: 'mp3', mimeType: 'audio/mpeg', kind: 'file' },
  m4a: { ext: 'm4a', mimeType: 'audio/mp4', kind: 'file' },
  wav: { ext: 'wav', mimeType: 'audio/wav', kind: 'file' },
  mp4: { ext: 'mp4', mimeType: 'video/mp4', kind: 'file' },
  gif: { ext: 'gif', mimeType: 'image/gif', kind: 'image' },
};

const KNOWN_WINDOWS_FFMPEG = [
  'D:\\tool\\Virtual Desktop\\ffmpeg.exe',
  'C:\\Program Files\\Virtual Desktop Streamer\\ffmpeg.exe',
  'C:\\ffmpeg\\bin\\ffmpeg.exe',
  'D:\\ffmpeg\\bin\\ffmpeg.exe',
];

let cachedFfmpegPath = null;
const mediaItems = new Map();

export function findFfmpegPath() {
  if (cachedFfmpegPath && fs.existsSync(cachedFfmpegPath)) {
    return cachedFfmpegPath;
  }
  cachedFfmpegPath = null;

  const candidates = [];
  if (process.env.FFMPEG_PATH) {
    candidates.push(process.env.FFMPEG_PATH);
  }
  candidates.push(path.join(ROOT_DIR, 'bin', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'));

  const exeName = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const pathEnv = process.env.PATH || process.env.Path || '';
  for (const dir of pathEnv.split(path.delimiter)) {
    const trimmed = dir.trim();
    if (trimmed) candidates.push(path.join(trimmed, exeName));
  }

  if (process.platform === 'win32') {
    candidates.push(...KNOWN_WINDOWS_FFMPEG);
  }

  for (const candidate of candidates) {
    try {
      if (candidate && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        cachedFfmpegPath = candidate;
        return cachedFfmpegPath;
      }
    } catch {
      // ignore inaccessible paths
    }
  }
  return null;
}

function sanitizeDisplayBase(originalName = 'media') {
  const base = path.basename(originalName, path.extname(originalName || '')).trim();
  const cleaned = base.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim();
  return (cleaned || 'media').slice(0, 80);
}

function runFfmpeg(ffmpegPath, args, timeoutMs = 15 * 60_000) {
  return new Promise((resolve, reject) => {
    execFile(
      ffmpegPath,
      args,
      { windowsHide: true, timeout: timeoutMs, maxBuffer: 12 * 1024 * 1024 },
      (err, _stdout, stderr) => {
        if (err) {
          err.stderrText = String(stderr || err.message || '');
          return reject(err);
        }
        resolve(String(stderr || ''));
      }
    );
  });
}

function probeDurationSeconds(ffmpegPath, inputPath) {
  return new Promise((resolve) => {
    execFile(
      ffmpegPath,
      ['-hide_banner', '-i', inputPath],
      { windowsHide: true, timeout: 15_000, maxBuffer: 2 * 1024 * 1024 },
      (_err, _stdout, stderr) => {
        const text = String(stderr || '');
        const match = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/i);
        if (!match) return resolve(0);
        const hrs = Number(match[1]) || 0;
        const mins = Number(match[2]) || 0;
        const secs = Number(match[3]) || 0;
        resolve(hrs * 3600 + mins * 60 + secs);
      }
    );
  });
}

function registerMediaResult({ id, storedName, fullPath, displayName, format, originalSize }) {
  const meta = FORMAT_META[format];
  if (!fs.existsSync(fullPath)) {
    const err = new Error('未生成输出文件');
    err.status = 500;
    throw err;
  }
  const stat = fs.statSync(fullPath);
  if (stat.size <= 0) {
    try {
      fs.unlinkSync(fullPath);
    } catch {
      // ignore
    }
    const err = new Error('生成的文件为空');
    err.status = 400;
    throw err;
  }

  const item = {
    id,
    fileName: displayName,
    storedName,
    fullPath,
    format,
    kind: meta.kind,
    mimeType: meta.mimeType,
    size: stat.size,
    originalSize: originalSize || 0,
    createdAt: Date.now(),
  };
  mediaItems.set(id, item);

  return {
    id: item.id,
    fileName: item.fileName,
    format: item.format,
    kind: item.kind,
    mimeType: item.mimeType,
    size: item.size,
    downloadUrl: `/api/media/download/${item.id}`,
  };
}

function requireFfmpeg() {
  const ffmpegPath = findFfmpegPath();
  if (!ffmpegPath) {
    const err = new Error('未检测到本机 FFmpeg，无法处理该媒体');
    err.status = 503;
    throw err;
  }
  return ffmpegPath;
}

export function getMediaItem(id) {
  const item = mediaItems.get(id);
  if (!item) return null;
  if (!fs.existsSync(item.fullPath)) {
    mediaItems.delete(id);
    return null;
  }
  return item;
}

export function cleanupOldMediaTmp(maxAgeMs = 60 * 60 * 1000) {
  const tmpDir = getMediaTmpDir();
  if (!fs.existsSync(tmpDir)) return;
  const now = Date.now();

  for (const [id, item] of mediaItems.entries()) {
    if (now - item.createdAt > maxAgeMs || !fs.existsSync(item.fullPath)) {
      try {
        if (fs.existsSync(item.fullPath)) fs.unlinkSync(item.fullPath);
      } catch {
        // ignore
      }
      mediaItems.delete(id);
    }
  }

  try {
    for (const entry of fs.readdirSync(tmpDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const fullPath = path.join(tmpDir, entry.name);
      try {
        const stat = fs.statSync(fullPath);
        if (now - stat.mtimeMs > maxAgeMs) {
          fs.unlinkSync(fullPath);
        }
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }
}

export function clearAllMediaTmp() {
  for (const item of mediaItems.values()) {
    try {
      if (fs.existsSync(item.fullPath)) fs.unlinkSync(item.fullPath);
    } catch {
      // ignore
    }
  }
  mediaItems.clear();

  const tmpDir = getMediaTmpDir();
  if (!fs.existsSync(tmpDir)) return;
  try {
    for (const entry of fs.readdirSync(tmpDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      try {
        fs.unlinkSync(path.join(tmpDir, entry.name));
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }
}

export async function extractAudioFile({
  inputPath,
  originalName = 'audio',
  format = 'mp3',
  quality = 'standard',
}) {
  const ffmpegPath = requireFfmpeg();
  const normalizedFormat = ['mp3', 'm4a', 'wav'].includes(format) ? format : 'mp3';
  const bitrate = quality === 'high' ? '320k' : '192k';

  ensureDirs();
  const id = createId('media');
  const storedName = `${id}.${normalizedFormat}`;
  const fullPath = path.join(getMediaTmpDir(), storedName);
  const displayName = `${sanitizeDisplayBase(originalName)}.${normalizedFormat}`;

  let args;
  if (normalizedFormat === 'mp3') {
    args = ['-y', '-i', inputPath, '-vn', '-acodec', 'libmp3lame', '-b:a', bitrate, fullPath];
  } else if (normalizedFormat === 'm4a') {
    args = [
      '-y',
      '-i',
      inputPath,
      '-vn',
      '-acodec',
      'aac',
      '-b:a',
      bitrate,
      '-movflags',
      '+faststart',
      fullPath,
    ];
  } else {
    args = ['-y', '-i', inputPath, '-vn', '-acodec', 'pcm_s16le', fullPath];
  }

  try {
    await runFfmpeg(ffmpegPath, args, 10 * 60_000);
  } catch (err) {
    const text = String(err.stderrText || err.message || '');
    const noAudio = /does not contain any stream|Output file #0 does not contain|no audio/i.test(text);
    const cleanErr = new Error(noAudio ? '该视频不包含音轨' : '音频提取失败，请检查文件是否损坏');
    cleanErr.status = noAudio ? 400 : 500;
    cleanErr.detail = text.slice(-400);
    throw cleanErr;
  }

  return registerMediaResult({ id, storedName, fullPath, displayName, format: normalizedFormat });
}

export async function compressVideoFile({
  inputPath,
  originalName = 'video',
  preset = 'wechat',
  mute = false,
}) {
  const ffmpegPath = requireFfmpeg();
  ensureDirs();
  const id = createId('vid');
  const storedName = `${id}.mp4`;
  const fullPath = path.join(getMediaTmpDir(), storedName);
  const suffix = preset === 'wechat' ? '_微信' : preset === 'half' ? '_压缩' : '_MP4';
  const displayName = `${sanitizeDisplayBase(originalName)}${suffix}.mp4`;
  const audioArgs = mute ? ['-an'] : ['-c:a', 'aac', '-b:a', preset === 'wechat' ? '96k' : '128k'];

  const buildWechatArgs = (durationSec) => {
    const dur = Math.max(durationSec || 30, 1);
    const audioReserve = mute ? 0 : 96;
    const targetTotalKbps = Math.floor((23.5 * 8 * 1024) / dur);
    const videoKbps = Math.min(Math.max(targetTotalKbps - audioReserve, 250), 3500);
    const maxRate = Math.round(videoKbps * 1.3);
    const bufSize = Math.round(videoKbps * 2);
    return [
      '-y',
      '-i',
      inputPath,
      '-vf',
      "scale=-2:'min(720,ih)'",
      '-c:v',
      'libx264',
      '-preset',
      'fast',
      '-b:v',
      `${videoKbps}k`,
      '-maxrate',
      `${maxRate}k`,
      '-bufsize',
      `${bufSize}k`,
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      ...audioArgs,
      fullPath,
    ];
  };

  try {
    if (preset === 'remux') {
      try {
        await runFfmpeg(
          ffmpegPath,
          [
            '-y',
            '-i',
            inputPath,
            '-c:v',
            'copy',
            '-movflags',
            '+faststart',
            ...(mute ? ['-an'] : ['-c:a', 'aac', '-b:a', '192k']),
            fullPath,
          ],
          5 * 60_000
        );
      } catch {
        // Fallback when container video codec isn't MP4-compatible
        await runFfmpeg(
          ffmpegPath,
          [
            '-y',
            '-i',
            inputPath,
            '-c:v',
            'libx264',
            '-preset',
            'fast',
            '-crf',
            '22',
            '-pix_fmt',
            'yuv420p',
            '-movflags',
            '+faststart',
            ...audioArgs,
            fullPath,
          ],
          20 * 60_000
        );
      }
    } else if (preset === 'half') {
      await runFfmpeg(
        ffmpegPath,
        [
          '-y',
          '-i',
          inputPath,
          '-vf',
          "scale=-2:'min(1080,ih)'",
          '-c:v',
          'libx264',
          '-preset',
          'fast',
          '-crf',
          '24',
          '-pix_fmt',
          'yuv420p',
          '-movflags',
          '+faststart',
          ...audioArgs,
          fullPath,
        ],
        20 * 60_000
      );
    } else {
      const durationSec = await probeDurationSeconds(ffmpegPath, inputPath);
      await runFfmpeg(ffmpegPath, buildWechatArgs(durationSec), 20 * 60_000);
    }
  } catch (err) {
    const cleanErr = new Error('视频处理失败，请确认文件是常见视频格式');
    cleanErr.status = 500;
    cleanErr.detail = String(err.stderrText || err.message || '').slice(-400);
    throw cleanErr;
  }

  return registerMediaResult({ id, storedName, fullPath, displayName, format: 'mp4' });
}

export async function convertVideoToGif({
  inputPath,
  originalName = 'sticker',
  startSec = 0,
  durationSec = 5,
  preset = 'sticker',
}) {
  const ffmpegPath = requireFfmpeg();
  ensureDirs();
  const id = createId('gif');
  const storedName = `${id}.gif`;
  const fullPath = path.join(getMediaTmpDir(), storedName);
  const displayName = `${sanitizeDisplayBase(originalName)}_${preset === 'hd' ? '动图' : '表情'}.gif`;

  const safeStart = Math.max(0, Number(startSec) || 0);
  const safeDuration = Math.min(Math.max(Number(durationSec) || 5, 1), 15);

  const runGifPass = async (maxWidth, fps) => {
    const vf = `fps=${fps},scale='min(${maxWidth},iw)':-2:flags=lanczos,split[s0][s1];[s0]palettegen=stats_mode=diff[p];[s1][p]paletteuse=dither=bayer`;
    await runFfmpeg(
      ffmpegPath,
      [
        '-y',
        '-ss',
        safeStart.toFixed(2),
        '-t',
        safeDuration.toFixed(2),
        '-i',
        inputPath,
        '-vf',
        vf,
        '-loop',
        '0',
        fullPath,
      ],
      5 * 60_000
    );
  };

  try {
    if (preset === 'hd') {
      await runGifPass(640, 15);
    } else {
      await runGifPass(480, 12);
      // Guarantee WeChat custom sticker limit (<= 1MB) with one automatic downscale retry
      if (fs.existsSync(fullPath) && fs.statSync(fullPath).size > 1024 * 1024) {
        await runGifPass(320, 10);
      }
    }
  } catch (err) {
    const cleanErr = new Error('表情包生成失败，请换个时间段或视频试试');
    cleanErr.status = 500;
    cleanErr.detail = String(err.stderrText || err.message || '').slice(-400);
    throw cleanErr;
  }

  return registerMediaResult({ id, storedName, fullPath, displayName, format: 'gif' });
}
