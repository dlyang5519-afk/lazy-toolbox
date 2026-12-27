const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const MAX_FILES = 200;
const MAX_TOTAL_BYTES = 500 * 1024 * 1024;

// Precomputed CRC32 table
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let j = 0; j < 8; j++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosTimeDate(date) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const year = Math.max(1980, d.getFullYear());
  const dosTime =
    ((d.getHours() & 0x1f) << 11) |
    ((d.getMinutes() & 0x3f) << 5) |
    ((Math.floor(d.getSeconds() / 2)) & 0x1f);
  const dosDate =
    (((year - 1980) & 0x7f) << 9) |
    (((d.getMonth() + 1) & 0x0f) << 5) |
    (d.getDate() & 0x1f);
  return { dosTime, dosDate };
}

function collectEntries(inputPaths) {
  const entries = [];
  const usedNames = new Set();
  let totalBytes = 0;

  function uniqueEntryName(rawName) {
    const clean = String(rawName || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!clean) return 'file';
    if (!usedNames.has(clean)) {
      usedNames.add(clean);
      return clean;
    }
    const slash = clean.lastIndexOf('/');
    const dir = slash >= 0 ? clean.slice(0, slash + 1) : '';
    const base = slash >= 0 ? clean.slice(slash + 1) : clean;
    const dot = base.lastIndexOf('.');
    const stem = dot > 0 ? base.slice(0, dot) : base;
    const ext = dot > 0 ? base.slice(dot) : '';
    let n = 2;
    while (usedNames.has(`${dir}${stem}_${n}${ext}`)) n++;
    const finalName = `${dir}${stem}_${n}${ext}`;
    usedNames.add(finalName);
    return finalName;
  }

  function walk(fullPath, entryName) {
    if (entries.length >= MAX_FILES || totalBytes >= MAX_TOTAL_BYTES) return;
    let stat;
    try {
      stat = fs.statSync(fullPath);
    } catch {
      return;
    }
    if (stat.isDirectory()) {
      let children = [];
      try {
        children = fs.readdirSync(fullPath);
      } catch {
        return;
      }
      for (const child of children) {
        if (entries.length >= MAX_FILES || totalBytes >= MAX_TOTAL_BYTES) break;
        walk(path.join(fullPath, child), `${entryName}/${child}`);
      }
    } else if (stat.isFile()) {
      if (totalBytes + stat.size > MAX_TOTAL_BYTES) return;
      totalBytes += stat.size;
      entries.push({
        fullPath,
        name: uniqueEntryName(entryName),
        mtime: stat.mtime,
      });
    }
  }

  for (const rawPath of inputPaths || []) {
    if (typeof rawPath !== 'string' || !rawPath) continue;
    const baseName = path.basename(rawPath) || 'item';
    walk(rawPath, baseName);
  }
  return entries;
}

/**
 * Creates a standard ZIP archive with UTF-8 flag bit 11 (0x0800) so Chinese
 * filenames extract properly in Windows Explorer, 7-Zip, macOS, and Android.
 */
function createZipFromPaths(inputPaths, outputZipPath) {
  const entries = collectEntries(inputPaths);
  if (entries.length === 0) {
    throw new Error('没有可打包的文件');
  }

  fs.mkdirSync(path.dirname(outputZipPath), { recursive: true });

  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  for (const entry of entries) {
    const rawData = fs.readFileSync(entry.fullPath);
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const crc = crc32(rawData);
    const deflated = zlib.deflateRawSync(rawData, { level: 6 });
    const useStore = deflated.length >= rawData.length;
    const method = useStore ? 0 : 8;
    const payload = useStore ? rawData : deflated;
    const { dosTime, dosDate } = toDosTimeDate(entry.mtime);

    // Local file header (30 bytes + filename)
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0); // signature
    lfh.writeUInt16LE(20, 4);         // version needed
    lfh.writeUInt16LE(0x0800, 6);     // UTF-8 filename flag
    lfh.writeUInt16LE(method, 8);     // compression method
    lfh.writeUInt16LE(dosTime, 10);
    lfh.writeUInt16LE(dosDate, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(payload.length, 18);
    lfh.writeUInt32LE(rawData.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);         // extra length

    localChunks.push(lfh, nameBuf, payload);

    // Central directory header (46 bytes + filename)
    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0); // signature
    cdh.writeUInt16LE(20, 4);         // version made by
    cdh.writeUInt16LE(20, 6);         // version needed
    cdh.writeUInt16LE(0x0800, 8);     // UTF-8 filename flag
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(dosTime, 12);
    cdh.writeUInt16LE(dosDate, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(payload.length, 20);
    cdh.writeUInt32LE(rawData.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);         // extra length
    cdh.writeUInt16LE(0, 32);         // comment length
    cdh.writeUInt16LE(0, 34);         // disk number
    cdh.writeUInt16LE(0, 36);         // internal attrs
    cdh.writeUInt32LE(0, 38);         // external attrs
    cdh.writeUInt32LE(offset, 42);    // local header offset

    centralChunks.push(cdh, nameBuf);
    offset += lfh.length + nameBuf.length + payload.length;
  }

  const centralBuf = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  const outBuf = Buffer.concat([...localChunks, centralBuf, eocd]);
  fs.writeFileSync(outputZipPath, outBuf);
  return {
    fileCount: entries.length,
    size: outBuf.length,
    path: outputZipPath,
  };
}

module.exports = { createZipFromPaths };
