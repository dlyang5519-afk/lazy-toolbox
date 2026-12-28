const fs = require('node:fs');
const path = require('node:path');
const { Transform, Writable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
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

function crc32(buf, previous) {
  if (zlib.crc32) return zlib.crc32(buf, previous);
  let crc = previous ^ 0xffffffff;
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

async function collectEntries(inputPaths) {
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

  async function walk(fullPath, entryName, depth = 0) {
    const stat = await fs.promises.lstat(fullPath);
    if (stat.isSymbolicLink()) return;
    if (depth > 64) throw Error('目录层级过深');
    if (stat.isDirectory()) {
      const dir = await fs.promises.opendir(fullPath);
      for await (const child of dir) {
        await walk(path.join(fullPath, child.name), entryName + '/' + child.name, depth + 1);
      }
    } else if (stat.isFile()) {
      totalBytes += stat.size;
      if (entries.length >= MAX_FILES || totalBytes > MAX_TOTAL_BYTES) {
        throw Error('最多打包 200 个文件，合计 500 MiB');
      }
      entries.push({ fullPath, name: uniqueEntryName(entryName), mtime: stat.mtime, size: stat.size });
    }
  }

  for (const rawPath of inputPaths || []) {
    if (typeof rawPath !== 'string' || !rawPath) continue;
    const baseName = path.basename(rawPath) || 'item';
    await walk(rawPath, baseName);
  }
  return entries;
}

// Only the central directory is buffered. Patch each local header after the
// deflater finishes, so even ZIP readers without data descriptor support work.
async function createZipFromPaths(inputPaths, outputZipPath) {
  const entries = await collectEntries(inputPaths);
  if (!entries.length) throw Error('没有可打包的文件');
  await fs.promises.mkdir(path.dirname(outputZipPath), { recursive: true });
  const file = await fs.promises.open(outputZipPath, 'wx');
  try {
    const size = await writeZip(entries, file);
    await file.close();
    return { fileCount: entries.length, size, path: outputZipPath };
  } catch (err) {
    await file.close().catch(() => {});
    await fs.promises.unlink(outputZipPath).catch(() => {});
    throw err;
  }
}

async function writeZip(entries, file) {
  const centralChunks = [];
  let offset = 0;
  async function write(buf, position = offset) {
    for (let n = 0; n < buf.length;) {
      const { bytesWritten } = await file.write(buf, n, buf.length - n, position + n);
      if (!bytesWritten) throw Error('无法写入 ZIP 文件');
      n += bytesWritten;
    }
  }
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const method = 8;
    const { dosTime, dosDate } = toDosTimeDate(entry.mtime);
    let crc = 0, size = 0;
    const start = offset;
    offset += 30 + nameBuf.length;
    await pipeline(
      fs.createReadStream(entry.fullPath),
      new Transform({
        transform(chunk, _encoding, cb) {
          size += chunk.length;
          if (size > entry.size) return cb(Error('打包期间源文件发生变化'));
          crc = crc32(chunk, crc);
          cb(null, chunk);
        },
      }),
      zlib.createDeflateRaw({ level: 6 }),
      new Writable({
        write(chunk, _encoding, cb) {
          write(chunk).then(() => { offset += chunk.length; cb(); }, cb);
        },
      })
    );
    if (size !== entry.size) throw Error('打包期间源文件发生变化');
    const compressed = offset - start - 30 - nameBuf.length;

    // Local file header (30 bytes + filename)
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0); // signature
    lfh.writeUInt16LE(20, 4);         // version needed
    lfh.writeUInt16LE(0x0800, 6);     // UTF-8 filename flag
    lfh.writeUInt16LE(method, 8);     // compression method
    lfh.writeUInt16LE(dosTime, 10);
    lfh.writeUInt16LE(dosDate, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(compressed, 18);
    lfh.writeUInt32LE(size, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);         // extra length

    await write(Buffer.concat([lfh, nameBuf]), start);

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
    cdh.writeUInt32LE(compressed, 20);
    cdh.writeUInt32LE(size, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);         // extra length
    cdh.writeUInt16LE(0, 32);         // comment length
    cdh.writeUInt16LE(0, 34);         // disk number
    cdh.writeUInt16LE(0, 36);         // internal attrs
    cdh.writeUInt32LE(0, 38);         // external attrs
    cdh.writeUInt32LE(start, 42);    // local header offset

    centralChunks.push(cdh, nameBuf);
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

  const directory = Buffer.concat([centralBuf, eocd]);
  await write(directory);
  return offset + directory.length;
}

module.exports = { createZipFromPaths };
