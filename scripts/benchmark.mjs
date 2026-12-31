// Synthetic fixed workload. Never open the real clipboard or production database.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createClipboardSync } from '../electron/modules/clipboard-sync.cjs';
import { createZipFromPaths } from '../electron/modules/mini-zip.cjs';
import { initStore, readDb, cleanupExpiredClips, mutateDb } from '../server/store.mjs';
import { startScheduler } from '../server/scheduler.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lazy-bench-'));
try {
  initStore(tmp);
  readDb();
  mutateDb(db => { db.reminders = []; });
  let reads = 0, writes = 0, timer;
  const original = { setInterval, clearInterval, write: fs.writeFileSync };
  globalThis.setInterval = fn => { timer = fn; return 1; };
  globalThis.clearInterval = () => {};
  fs.writeFileSync = (...args) => { writes++; return original.write(...args); };
  const stop = startScheduler({ broadcast() {} });
  for (let i = 0; i < 4; i++) stop.wake();
  stop();
  console.log('idle writes / 4 ticks:', writes);
  writes = 0;
  for (let i = 0; i < 100; i++) cleanupExpiredClips();
  console.log('writes / 100 clean reads:', writes);
  fs.writeFileSync = original.write;
  const bitmap = Buffer.alloc(32 * 1024 * 1024, 42);
  const sync = createClipboardSync({
    clipboard: { availableFormats: () => ['image/png'], readText: () => '',
      readBuffer() { reads++; return Buffer.from(bitmap); } },
    getSequence: () => 17, isQuitting: () => false, getServerHandle: () => ({})
  });
  sync.start(true);
  reads = 0;
  const start = performance.now();
  for (let i = 0; i < 20; i++) timer();
  console.log('20 polls after seed:', reads, 'copies,', reads * 32, 'MiB,', (performance.now()-start).toFixed(1), 'ms');
  sync.stop();
  Object.assign(globalThis, { setInterval: original.setInterval, clearInterval: original.clearInterval });
  const file = path.join(tmp, 'fixture.bin');
  for (let i = 0; i < 4; i++) fs.appendFileSync(file, bitmap);
  globalThis.gc?.();
  const rss = process.memoryUsage.rss();
  let peak = rss, last = performance.now(), gap = 0;
  function sample() {
    const now = performance.now();
    gap = Math.max(gap, now - last);
    last = now;
    peak = Math.max(peak, process.memoryUsage.rss());
  }
  const beat = setInterval(sample, 5);
  try {
    const before = performance.now();
    await createZipFromPaths([file], path.join(tmp, 'out.zip'));
    sample();
    console.log('ZIP 128 MiB, elapsed ms:', (performance.now()-before).toFixed(1),
      'max heartbeat gap ms:', gap.toFixed(1), 'sampled RSS delta MiB:', ((peak-rss)/1048576).toFixed(1));
  } finally { clearInterval(beat); }
} finally {
  if (path.dirname(tmp) === os.tmpdir() && path.basename(tmp).startsWith('lazy-bench-'))
    fs.rmSync(tmp, { recursive: true, force: true });
}
