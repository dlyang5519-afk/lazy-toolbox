// Run with node --expose-gc in an isolated worktree. No real clipboard, LAN or database.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { mock } from 'node:test';

const root = path.resolve(process.argv[2] || path.join(import.meta.dirname, '..'));
const load = name => import(pathToFileURL(path.join(root, name)));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lazybox-bench-'));
process.env.LAZYBOX_DATA_DIR = tmp;
const { createClipboardSync } = await load('electron/modules/clipboard-sync.cjs');
const { initStore, mutateDb, readDb } = await load('server/store.mjs');
const { startScheduler } = await load('server/scheduler.mjs');
const { getNetworkSnapshot } = await load('server/network.mjs');
const { startServer } = await load('server/index.mjs');
const { createRecentFilesManager } = await load('electron/modules/recent-files.cjs');
const print = (name, n) => console.log(name, Number(n.toFixed(3)));
const rss = () => process.memoryUsage.rss() / 1048576;
async function measure(label, n, fn) {
  const times = [];
  for (let i = 0; i < n; ++i) {
    const before = performance.now();
    await fn(i);
    times.push(performance.now() - before);
  }
  times.sort((a,b) => a-b);
  print(label + ' median ms', times[n >> 1]);
  print(label + ' p95 ms', times[Math.ceil(n * .95) - 1]);
}
let handle;
try {
  initStore(tmp);
  mutateDb(db => { db.reminders = []; });
  mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: Date.now() });
  let polls = 0;
  const sync = createClipboardSync({ clipboard: {}, getSequence: () => ++polls && 42,
    subscribe: () => () => {}, isQuitting: () => false, getServerHandle: () => ({}) });
  let ticks = 0;
  const original = globalThis.setInterval;
  globalThis.setInterval = (fn, ms) => original(() => { if (ms === 15000) ticks++; fn(); }, ms);
  const stop = startScheduler({ broadcast() {} });
  sync.start(true);
  polls = 0;
  mock.timers.tick(86400000);
  print('unchanged clipboard polls / virtual day', polls);
  print('idle scheduler recurring 15 s ticks / virtual day', ticks);
  stop();
  sync.stop();
  globalThis.setInterval = original;
  mock.timers.reset();

  const iface = os.networkInterfaces;
  os.networkInterfaces = () => ({ wifi: [{ address: '192.168.1.3', family: 'IPv4' }] });
  await getNetworkSnapshot(3838);
  await measure('same LAN snapshot', 60, () => getNetworkSnapshot(3838));
  os.networkInterfaces = iface;
  handle = await startServer({ dataDir: tmp, port: 0, isolated: true, onNativeNotify() {} });
  global.gc?.();
  print('isolated Node idle RSS MiB', rss());
  const cpu = process.cpuUsage();
  await sleep(2000);
  const idle = process.cpuUsage(cpu);
  print('isolated Node CPU ms / 2 s', (idle.system + idle.user) / 1000);
  const png = Buffer.alloc(12 * 1048576, 17);
  await measure('12 MiB desktop ingest', 10, () => handle.ingestDesktopImage(png));
  const files = path.join(tmp, 'synthetic');
  fs.mkdirSync(files);
  for (let i = 0; i < 1000; i++) fs.writeFileSync(path.join(files, i+'.txt'), '');
  const app = { getPath: k => k === 'desktop' ? files : '', getFileIcon: () => null };
  const recent = createRecentFilesManager({ app, shell: {}, recentDir: '' });
  const appData = process.env.APPDATA;
  process.env.APPDATA = '';
  await recent.getRecentFiles();
  await measure('recent files 1000', 12, () => recent.getRecentFiles());
  process.env.APPDATA = appData;
  mutateDb(db => { db.clips = Array.from({length: 240}, (_,id) => ({
    id: String(id), kind:'text', text: 'x'.repeat(32768), pinned:true
  })); });
  await measure('water with 7.5 MiB history', 20, i => handle.logWaterQuick(1, '2028-01-01', 'op_'+i));
  console.log('persisted water count', readDb().waterLogs['2028-01-01']);
} finally {
  await handle?.stop();
  if (path.dirname(tmp) === os.tmpdir() && path.basename(tmp).startsWith('lazybox-bench-'))
    fs.rmSync(tmp, { recursive:true, force:true });
}
