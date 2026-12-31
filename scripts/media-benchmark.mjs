// node --expose-gc scripts/media-benchmark.mjs [source root with dependencies]
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(process.argv[2] || path.join(import.meta.dirname, '..'));
const load = name => import(pathToFileURL(path.join(root, name)));
const { isolatedServer } = await load('scripts/isolated-server.mjs');
const { cleanupOldMediaTmp } = await load('server/media.mjs');
const median = values => values.toSorted((a, b) => a - b)[values.length >> 1];

await isolatedServer(async ({ base, dir }) => {
  const outfile = path.join(dir, 'api.mjs');
  await build({ entryPoints: [path.join(root, 'src/api.ts')], bundle: true, outfile,
    format: 'esm', define: { 'import.meta.env': JSON.stringify({ VITE_ANDROID_SHELL: '1' }) } });
  const { api } = await import(pathToFileURL(outfile));
  globalThis.window = { setTimeout, clearTimeout };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => base } });

  const folder = path.join(dir, 'media-tmp');
  for (let i = 0; i < 1200; i++) fs.writeFileSync(path.join(folder, 'src_' + i + '.mp4'), 'x');
  const blocking = [], total = [];
  for (let i = 0; i < 7; i++) {
    const start = performance.now();
    const pending = cleanupOldMediaTmp();
    blocking.push(performance.now() - start);
    await pending;
    total.push(performance.now() - start);
  }
  console.log('cleanup 1200 files x7 median ms', {
    synchronous: +median(blocking).toFixed(3), total: +median(total).toFixed(3),
  });

  const file = new Blob([Buffer.alloc(24 * 1048576, 42)]);
  const first = await api.uploadClipFile(file, 'file.bin', '', 'same_op');
  let writes = 0, sent = 0, probes = 0;
  const { createWriteStream } = fs;
  const original = globalThis.fetch;
  globalThis.fetch = (url, options) => {
    if (options.body instanceof FormData) sent += options.body.get('file').size;
    else probes++;
    return original(url, options);
  };
  fs.createWriteStream = (...args) => {
    const stream = createWriteStream(...args);
    stream.on('close', () => { writes += stream.bytesWritten; });
    return stream;
  };
  const samples = [];
  globalThis.gc?.();
  const rss = process.memoryUsage.rss();
  let peak = rss;
  const sampler = setInterval(() => { peak = Math.max(peak, process.memoryUsage.rss()); }, 5);
  try {
    for (let i = 0; i < 7; i++) {
      const start = performance.now();
      const result = await api.uploadClipFile(file, 'file.bin', '', 'same_op', true);
      if (result.clip.id !== first.clip.id) throw Error('replay mismatch');
      samples.push(+(performance.now() - start).toFixed(2));
    }
  } finally {
    fs.createWriteStream = createWriteStream;
    globalThis.fetch = original;
    clearInterval(sampler);
  }
  console.log('24 MiB x7 replay', {
    samples, medianMs: median(samples), payloadMiB: sent / 1048576, probes,
    diskMiB: writes / 1048576, sampledRssDeltaMiB: +((peak - rss) / 1048576).toFixed(2),
  });
});
