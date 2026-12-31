import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { ROOT_DIR, createId, getMediaTmpDir } from './store.mjs';

const MIME = { mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', mp4: 'video/mp4', gif: 'image/gif' };
const mediaItems = new Map();
export const activeMedia = new Set();
const jobs = new Set();

async function discoverFfmpeg(preferred, searchPath) {
  const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const candidates = [
    preferred,
    path.join(ROOT_DIR, 'bin', exe),
    ...searchPath.split(path.delimiter).map(d => d.trim()).filter(Boolean).map(d => path.join(d, exe)),
  ];
  if (process.platform === 'win32') candidates.push(
    'D:\\tool\\Virtual Desktop\\ffmpeg.exe',
    'C:\\Program Files\\Virtual Desktop Streamer\\ffmpeg.exe',
    'C:\\ffmpeg\\bin\\ffmpeg.exe',
    'D:\\ffmpeg\\bin\\ffmpeg.exe',
  );
  for (const candidate of candidates) {
    if (candidate && (await fs.stat(candidate).catch(() => null))?.isFile()) return candidate;
  }
  return null;
}

let discovery;
export function findFfmpegPath() {
  const preferred = process.env.FFMPEG_PATH;
  const searchPath = process.env.PATH || process.env.Path || '';
  if (!discovery || discovery.preferred !== preferred || discovery.searchPath !== searchPath ||
      performance.now() >= discovery.until) {
    discovery = { preferred, searchPath, until: performance.now() + 5000,
      promise: discoverFfmpeg(preferred, searchPath) };
  }
  return discovery.promise;
}

export function getMediaItem(id) {
  const item = mediaItems.get(id);
  return item && path.dirname(item.fullPath) === getMediaTmpDir() ? item : null;
}

export async function cleanupOldMediaTmp(maxAgeMs = 60 * 60 * 1000) {
  const dir = getMediaTmpDir();
  const cutoff = Date.now() - maxAgeMs;
  const files = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  // Drop expired IDs before yielding so a new download can't race the unlink.
  for (const [id, item] of mediaItems) {
    if (item.createdAt < cutoff && !item.readers) mediaItems.delete(id);
  }
  async function sweep(file) {
    if (!file.isFile()) return;
    const full = path.join(dir, file.name);
    if (activeMedia.has(full) || mediaItems.get(path.parse(file.name).name)?.fullPath === full) return;
    if (maxAgeMs >= 0 && (await fs.stat(full)).mtimeMs >= cutoff) return;
    await fs.unlink(full);
  }
  // Keep the libuv queue available to uploads and DB work during a large sweep.
  for (let i = 0; i < files.length; i += 16) await Promise.allSettled(files.slice(i, i + 16).map(sweep));
}

// Closing all HTTP sockets does not mean that ffmpeg has released its handles
// or that an outstanding media-to-clip copy has committed.
export function mediaJob(handler) {
  return async (req, res) => {
    const job = handler(req, res);
    jobs.add(job);
    try { await job; }
    finally { jobs.delete(job); }
  };
}

export async function clearAllMediaTmp() {
  await Promise.allSettled(jobs);
  return cleanupOldMediaTmp(-Infinity);
}

// Two conversion slots. A disconnected client leaves the queue immediately.
let free = 2;
const waiting = new Set();
async function acquire(signal) {
  signal?.throwIfAborted();
  if (free) { free--; return; }
  await new Promise((resolve, reject) => {
    const resume = () => { signal?.removeEventListener('abort', cancel); resolve(); };
    const cancel = () => { waiting.delete(resume); reject(signal.reason); };
    waiting.add(resume);
    signal?.addEventListener('abort', cancel, { once: true });
  });
}

function release() {
  const next = waiting.values().next().value;
  if (!next) free++;
  else { waiting.delete(next); next(); }
}

function invoke(exe, args, timeout, signal, probe = false) {
  signal?.throwIfAborted();
  const flags = ['-nostdin', '-hide_banner', '-nostats'];
  if (!probe) flags.push('-loglevel', 'error', '-y');
  return new Promise((resolve, reject) => {
    const child = execFile(exe, [...flags, ...args],
      { windowsHide: true, timeout, signal, maxBuffer: 2 << 20 }, (err, _out, stderr) => {
        // On abort Node can call back before the Windows process releases both files.
        if (err?.code === 'ABORT_ERR') return child.once('close', () => reject(err));
        if (err?.code === 'ENOENT') discovery = null;
        if (err && !probe) return reject(Object.assign(err, { stderrText: stderr }));
        resolve(String(stderr || ''));
      });
  });
}

async function convert({ inputPath, originalName, signal }, { prefix, format, suffix = '', failure }, processFile) {
  const id = createId(prefix);
  const fullPath = path.join(getMediaTmpDir(), id + '.' + format);
  activeMedia.add(inputPath);
  activeMedia.add(fullPath);
  try {
    const exe = await findFfmpegPath();
    if (!exe) throw Object.assign(Error('未检测到本机 FFmpeg，无法处理该媒体'), { status: 503 });
    await acquire(signal);
    try {
      const run = (args, minutes) => invoke(exe, [...args, fullPath], minutes * 60_000, signal);
      const probe = () => invoke(exe, ['-i', inputPath], 15_000, signal, true);
      await processFile(run, probe, fullPath);
    } finally { release(); }

    const stat = await fs.stat(fullPath).catch(() => null);
    signal?.throwIfAborted();
    if (!stat) throw Object.assign(Error('未生成输出文件'), { status: 500 });
    if (!stat.size) throw Object.assign(Error('生成的文件为空'), { status: 400 });
    const base = path.parse(originalName).name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim();
    const fileName = (base || 'media').slice(0, 80).toWellFormed() + suffix + '.' + format;
    const result = { id, fileName, format, kind: format === 'gif' ? 'image' : 'file',
      mimeType: MIME[format], size: stat.size, downloadUrl: '/api/media/download/' + id };
    mediaItems.set(id, { ...result, fullPath, createdAt: Date.now(), readers: 0 });
    return result;
  } catch (err) {
    await fs.unlink(fullPath).catch(() => {});
    if (err.status || signal?.aborted) throw err;
    const text = String(err.stderrText || err.message || '');
    const noAudio = prefix === 'media' && /does not contain any stream|no audio/i.test(text);
    throw Object.assign(Error(noAudio ? '该视频不包含音轨' : failure), {
      status: noAudio ? 400 : 500, detail: text.slice(-400),
    });
  } finally {
    activeMedia.delete(inputPath);
    activeMedia.delete(fullPath);
  }
}

export function extractAudioFile(options) {
  const { inputPath, quality } = options;
  const format = ['mp3', 'm4a', 'wav'].includes(options.format) ? options.format : 'mp3';
  const bitrate = quality === 'high' ? '320k' : '192k';
  const codecs = {
    mp3: ['-acodec', 'libmp3lame', '-b:a', bitrate],
    m4a: ['-acodec', 'aac', '-b:a', bitrate, '-movflags', '+faststart'],
    wav: ['-acodec', 'pcm_s16le'],
  };
  return convert({ originalName: 'audio', ...options }, {
    prefix: 'media', format, failure: '音频提取失败，请检查文件是否损坏',
  }, run => run(['-i', inputPath, '-vn', ...codecs[format]], 10));
}

export function compressVideoFile(options) {
  const { inputPath } = options;
  const preset = ['half', 'remux'].includes(options.preset) ? options.preset : 'wechat';
  const suffix = preset === 'wechat' ? '_微信' : preset === 'half' ? '_压缩' : '_MP4';
  const mute = [true, 'true', '1'].includes(options.mute);
  const audio = rate => mute ? ['-an'] : ['-c:a', 'aac', '-b:a', rate];
  const fastStart = ['-movflags', '+faststart'];
  return convert({ originalName: 'video', ...options }, {
    prefix: 'vid', format: 'mp4', suffix, failure: '视频处理失败，请确认文件是常见视频格式',
  }, async (run, probe) => {
    if (preset === 'remux') {
      try { return await run(['-i', inputPath, '-c:v', 'copy', ...fastStart, ...audio('192k')], 5); }
      catch { options.signal?.throwIfAborted(); } // Fallback when container video codec isn't MP4-compatible.
    }

    const args = ['-i', inputPath];
    if (preset !== 'remux') args.push('-vf', "scale=-2:'min(" + (preset === 'wechat' ? 720 : 1080) + ",ih)'");
    args.push('-c:v', 'libx264', '-preset', 'fast');
    if (preset === 'wechat') {
      const parts = (await probe()).match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/i);
      const duration = parts ? +parts[1] * 3600 + +parts[2] * 60 + +parts[3] : 0;
      const total = Math.floor((23.5 * 8 * 1024) / Math.max(duration || 30, 1));
      const kbps = Math.min(Math.max(total - (mute ? 0 : 96), 250), 3500);
      args.push('-b:v', kbps + 'k', '-maxrate', Math.round(kbps * 1.3) + 'k', '-bufsize', kbps * 2 + 'k');
    } else {
      args.push('-crf', preset === 'half' ? '24' : '22');
    }
    return run([...args, '-pix_fmt', 'yuv420p', ...fastStart, ...audio(preset === 'wechat' ? '96k' : '128k')], 20);
  });
}

export function convertVideoToGif(options) {
  const { inputPath, startSec, durationSec, preset } = options;
  const start = Math.max(0, Number(startSec) || 0);
  const duration = Math.min(Math.max(Number(durationSec) || 5, 1), 15);
  const hd = preset === 'hd';
  return convert({ originalName: 'sticker', ...options }, {
    prefix: 'gif', format: 'gif', suffix: hd ? '_动图' : '_表情', failure: '表情包生成失败，请换个时间段或视频试试',
  }, async (run, _probe, fullPath) => {
    function pass(width, fps) {
      const filter = `fps=${fps},scale='min(${width},iw)':-2:flags=lanczos,split[s0][s1];[s0]palettegen=stats_mode=diff[p];[s1][p]paletteuse=dither=bayer`;
      return run(['-ss', start.toFixed(2), '-t', duration.toFixed(2), '-i', inputPath, '-vf', filter, '-loop', '0'], 5);
    }
    if (hd) return pass(640, 15);
    await pass(480, 12);
    if ((await fs.stat(fullPath)).size > 1024 * 1024) await pass(320, 10);
  });
}
