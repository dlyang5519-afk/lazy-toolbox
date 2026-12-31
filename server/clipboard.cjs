const fs = require('node:fs/promises');
const path = require('node:path');

const media = {
  '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.gif':'image/gif',
  '.webp':'image/webp', '.bmp':'image/bmp', '.avif':'image/avif', '.heic':'image/heic', '.heif':'image/heif',
  '.mp4':'video/mp4', '.mov':'video/quicktime', '.mkv':'video/x-matroska', '.webm':'video/webm',
  '.mp3':'audio/mpeg', '.m4a':'audio/mp4', '.wav':'audio/wav',
};
const documents = {
  '.pdf':'application/pdf', '.txt':'text/plain', '.md':'text/markdown', '.zip':'application/zip', '.json':'application/json',
};

function mimeFor(name, drop = false) {
  const ext = path.extname(name).toLowerCase();
  return media[ext] || (drop ? ext === '.avi' && 'video/x-msvideo' : documents[ext]) || 'application/octet-stream';
}

function cleanUrl(value) {
  const url = new URL(value);
  for (const key of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'spm', 'spm_id_from',
    'from', 'share_source', 'share_medium', 'share_plat', 'vd_source', 'buvid', 'fbclid', 'gclid']) {
    url.searchParams.delete(key);
  }
  return url.toString();
}

// One asynchronous write for a complete screenshot in the usual case.
// An existing file is never ours to remove, even on a name collision.
async function writeExclusive(target, data) {
  const file = await fs.open(target, 'wx');
  try {
    try {
      if (typeof data === 'string') return await file.writeFile(data);
      for (let offset = 0; offset < data.length;) {
        const { bytesWritten } = await file.write(data, offset, data.length - offset);
        if (!bytesWritten) throw Error('Incomplete file write');
        offset += bytesWritten;
      }
    } finally { await file.close(); }
  } catch (err) {
    await fs.unlink(target).catch(() => {});
    throw err;
  }
}

module.exports = { cleanUrl, mimeFor, writeExclusive };
