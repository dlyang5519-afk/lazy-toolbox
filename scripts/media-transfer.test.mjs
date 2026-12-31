import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import fs from 'node:fs';
import path from 'node:path';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { request } from 'node:http';
import { pathToFileURL } from 'node:url';
import { syncBuiltinESMExports } from 'node:module';
import { isolatedServer } from './isolated-server.mjs';
import { cleanupOldMediaTmp, findFfmpegPath } from '../server/media.mjs';
import { readDb } from '../server/store.mjs';
import { build } from 'esbuild';

function send(base, fields, file, name, route = '/api/clips/upload') {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.append(key, value);
  body.append('file', file, name);
  return fetch(base + route, { method: 'POST', body });
}

test('large offline retries recognize the right PC’s receipt, fall back on old servers and stop on network switch', () =>
  isolatedServer(async ({ base, dir }) => {
    const outfile = path.join(dir, 'api.mjs');
    await build({ entryPoints: ['src/api.ts'], bundle: true, outfile,
      format: 'esm', define: { 'import.meta.env': JSON.stringify({ VITE_ANDROID_SHELL: '1' }) } });
    const { api } = await import(pathToFileURL(outfile));
    const fetch = globalThis.fetch;
    const file = new Blob([Buffer.alloc(2 << 20, 36)]);
    let sends = 0, probes = 0, origin = base, mode, budget;
    const oldStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => origin } });
    globalThis.window = { setTimeout(fn, ms) { budget = ms; return setTimeout(fn, ms); }, clearTimeout };
    globalThis.fetch = (url, options) => {
      assert.ok(url.startsWith(base + '/'));
      if (url.endsWith('/receipt')) {
        probes++;
        if (mode === 'legacy') return new Response('old server', { status: 404 });
        if (mode === 'stale') origin += '/changed';
      } else sends++;
      return fetch(url, options);
    };
    try {
      const post = (id, retry = true) => api.uploadClipFile(file, 'bin.dat', '', id, retry);
      const { clip } = await post('retry', false);
      assert.equal(probes, 0);
      assert.deepEqual((await post('retry')).clip, clip);
      assert.equal(sends, 1);
      await fetch(base + '/api/clips/' + clip.id, { method: 'DELETE' });
      assert.equal((await post('retry')).clip, null);
      assert.equal(sends, 1);
      await post('new_item');
      mode = 'legacy';
      await post('old_pc');
      assert.equal(sends, 3);
      await api.uploadClipFile(new Blob(Array(9).fill(file)), 'large.dat');
      assert.ok(budget > 30_000 && budget <= 300_000);
      mode = 'stale';
      await assert.rejects(post('switch'), { name: 'AbortError' });
      assert.equal(sends, 4);
    } finally {
      globalThis.fetch = fetch;
      delete globalThis.window;
      if (oldStorage) Object.defineProperty(globalThis, 'localStorage', oldStorage);
      else delete globalThis.localStorage;
    }
  }));

async function eventually(predicate) {
  const end = performance.now() + 4000;
  while (!predicate() && performance.now() < end) await sleep(10);
  assert.ok(predicate());
}

test('a clock jump or an expired-file sweep cannot unlink a still-open multipart file', () =>
  isolatedServer(async ({ base, dir }) => {
    const folder = path.join(dir, 'media-tmp');
    const req = request(base + '/api/media/gif', { method: 'POST',
      headers: { 'Content-Type': 'multipart/form-data; boundary=fixture' } });
    req.on('error', () => {});
    req.write('--fixture\r\nContent-Disposition: form-data; name="file"; filename="slow.mp4"\r\n\r\n');
    req.write(Buffer.alloc(128 << 10));
    try {
      await eventually(() => fs.readdirSync(folder).length);
      await cleanupOldMediaTmp(-1);
      assert.equal(fs.readdirSync(folder).length, 1);
    } finally {
      req.destroy();
      await eventually(() => !fs.readdirSync(folder).length);
    }
  }));

test('ack lost on screenshot: parallel retries drain their bodies without extra file writes', () =>
  isolatedServer(async ({ base, handle }) => {
    const file = new Blob([Buffer.alloc(2 << 20, 7)], { type: 'image/png' });
    const upload = () => send(base, { source: 'android-screenshot', opId: 'screenshot_A' }, file, 'shot.png');
    const { clip } = await (await upload()).json();
    let writes = 0;
    const original = fs.createWriteStream;
    fs.createWriteStream = (...args) => { writes++; return original(...args); };
    try {
      const retry = async () => (await upload()).json();
      for (const result of await Promise.all(Array.from({ length: 8 }, retry))) {
        assert.equal(result.deduplicated, true);
        assert.deepEqual(result.clip, clip);
      }
      await fetch(base + '/api/clips/' + clip.id, { method: 'DELETE' });
      assert.deepEqual(await retry(), { clip: null, deduplicated: true, deleted: true });
      assert.equal(handle.getClips().length, 0);
      assert.deepEqual(fs.readdirSync(handle.getUploadsDir()), []);
      assert.equal(writes, 0);
    } finally { fs.createWriteStream = original; }
  }));

test('Unicode file names, parallel first delivery and range download', () =>
  isolatedServer(async ({ base, handle }) => {
    const file = new Blob(['0123456789']);
    const name = '🌴 café 한글 50%.txt';
    const post = () => send(base, { opId: 'first_race' }, file, name).then(r => r.json());
    const results = await Promise.all(Array.from({ length: 16 }, post));
    const { clip } = results[0];
    assert.equal(new Set(results.map(r => r.clip.id)).size, 1);
    assert.deepEqual(fs.readdirSync(handle.getUploadsDir()), [clip.storedName]);
    assert.equal(clip.fileName, name);
    const response = await fetch(base + '/uploads/' + clip.storedName, { headers: { Range: 'bytes=2-5' } });
    assert.equal(response.status, 206);
    assert.equal(await response.text(), '2345');
    assert.ok(response.headers.get('content-disposition').endsWith(encodeURIComponent(name)));
  }));

test('invalid multipart fields are rejected before opening the file', () =>
  isolatedServer(async ({ base, handle }) => {
    const bad = await send(base, { 'caption[0]': 'nested' }, new Blob(['test']), 'test.bin');
    assert.equal(bad.status, 400);
    assert.deepEqual(fs.readdirSync(handle.getUploadsDir()), []);
  }));

test('lost edit acknowledgements do not rewrite storage or restart reminder tracking', () =>
  isolatedServer(async ({ base }) => {
    const { clip } = await (await send(base, {}, new Blob(['sample']), 'file.txt')).json();
    const patch = () => fetch(base + '/api/clips/' + clip.id, { method: 'PATCH',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pinned: true }) }).then(r => r.json());
    const initialReminders = readDb().reminders;
    const result = await patch();
    assert.equal(result.clip.pinned, true);
    const committed = readDb();
    const retries = await Promise.all(Array.from({ length: 16 }, patch));
    assert.ok(retries.every(r => r.clip.pinned));
    assert.ok(readDb() === committed, 'idempotent edits committed again');
    assert.ok(readDb().reminders === initialReminders);
  }));

test('late disk failure does not orphan the partially written file', () =>
  isolatedServer(async ({ base, handle }) => {
    const original = fs.createWriteStream;
    fs.createWriteStream = (...args) => {
      const out = original(...args);
      out._writev = null;
      const write = out._write;
      out._write = (chunk, encoding, done) => write.call(out, chunk, encoding,
        () => done(Object.assign(Error('disk full'), { code: 'ENOSPC' })));
      return out;
    };
    try {
      const response = await send(base, {}, new Blob([Buffer.alloc(1024)]), 'partial.bin');
      assert.ok(response.status >= 500);
      assert.equal(handle.getClips().length, 0);
      await eventually(() => !fs.readdirSync(handle.getUploadsDir()).length);
    } finally { fs.createWriteStream = original; }
  }));

test('media sweep and binary discovery do not perform synchronous filesystem calls', () =>
  isolatedServer(async ({ dir }) => {
    const folder = path.join(dir, 'media-tmp');
    const files = ['old', 'live'].map(n => path.join(folder, n + '.gif'));
    for (const file of files) fs.writeFileSync(file, 'test');
    fs.utimesSync(files[0], 0, 0);
    const before = process.env.FFMPEG_PATH;
    process.env.FFMPEG_PATH = path.join(dir, 'sample.apk');
    let calls = 0;
    const saved = {};
    try {
      for (const key of ['readdirSync', 'statSync', 'existsSync', 'unlinkSync']) {
        saved[key] = fs[key];
        fs[key] = (...args) => { calls++; return saved[key](...args); };
      }
      await cleanupOldMediaTmp();
      assert.equal(await findFfmpegPath(), process.env.FFMPEG_PATH);
      assert.equal(calls, 0);
    } finally {
      Object.assign(fs, saved);
      if (before === undefined) delete process.env.FFMPEG_PATH;
      else process.env.FFMPEG_PATH = before;
    }
    assert.deepEqual(fs.readdirSync(folder), ['live.gif']);
  }));

// Stub only the process boundary. HTTP, temporary files, cleanup, and responses are real.
async function fixture(exec, run) {
  await isolatedServer(async ctx => {
    const prev = process.env.FFMPEG_PATH;
    process.env.FFMPEG_PATH = path.join(ctx.dir, 'sample.apk');
    const original = childProcess.execFile;
    childProcess.execFile = exec;
    syncBuiltinESMExports();
    try { await run(ctx); }
    finally {
      childProcess.execFile = original;
      syncBuiltinESMExports();
      if (prev === undefined) delete process.env.FFMPEG_PATH;
      else process.env.FFMPEG_PATH = prev;
    }
  });
}

test('ffmpeg partial output is rolled back together with its source on conversion failure', () =>
  fixture((exe, args, options, cb) => {
    fs.writeFileSync(args.at(-1), 'partial');
    cb(Error('interrupted'), '', 'no audio');
  }, async ({ base, dir }) => {
    const result = await send(base, {}, new Blob(['source']), 'clip.mp4', '/api/media/extract');
    assert.equal(result.status, 400);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'media-tmp')), []);
  }));

test('burst of conversions has bounded process fan-out and results survive export to clips', async () => {
  let live = 0, peak = 0;
  await fixture((exe, args, options, cb) => {
    peak = Math.max(peak, ++live);
    setTimeout(() => {
      fs.writeFileSync(args.at(-1), 'result');
      live--;
      cb(null, '', '');
    }, 20);
  }, async ({ base }) => {
    const request = async () => (await send(base, { format: 'wav' }, new Blob(['src']), '测试.mp4', '/api/media/extract')).json();
    const results = await Promise.all(Array.from({ length: 10 }, request));
    assert.equal(new Set(results.map(r => r.id)).size, 10);
    const result = results[0];
    assert.equal(result.fileName, '测试.wav');
    assert.equal(await (await fetch(base + result.downloadUrl)).text(), 'result');
    const { clip } = await (await fetch(base + '/api/media/to-clip/' + result.id, { method: 'POST' })).json();
    await cleanupOldMediaTmp(-1);
    assert.equal((await fetch(base + result.downloadUrl)).status, 404);
    assert.equal(await (await fetch(base + '/uploads/' + clip.storedName)).text(), 'result');
    assert.ok(peak > 0 && peak <= 2, 'peak ffmpeg: ' + peak);
  });
});

test('disconnecting cancels queued and running conversions without remux retry or orphan files', async () => {
  let starts = 0, exits = 0;
  await fixture((exe, args, options, cb) => {
    starts++;
    fs.writeFileSync(args.at(-1), 'partial');
    const child = new EventEmitter();
    options.signal?.addEventListener('abort', () => {
      cb(Object.assign(Error('cancel'), { code: 'ABORT_ERR' }));
      setImmediate(() => { exits++; child.emit('close'); });
    });
    return child;
  }, async ({ base, dir }) => {
    const folder = path.join(dir, 'media-tmp');
    const clients = Array.from({ length: 4 }, () => new AbortController());
    function submit({ signal }) {
      const body = new FormData();
      body.append('preset', 'remux');
      body.append('file', new Blob(['src']), 'test.mp4');
      return fetch(base + '/api/media/video-compress', { method: 'POST', body, signal }).catch(e => e.name);
    }
    const posts = clients.slice(0, 2).map(submit);
    try {
      await eventually(() => starts === 2);
      posts.push(...clients.slice(2).map(submit));
      await eventually(() => starts === 2 && fs.readdirSync(folder).length === 6);
      await cleanupOldMediaTmp(-1);
      assert.equal(fs.readdirSync(folder).length, 6);
      clients.slice(2).forEach(c => c.abort());
      await eventually(() => fs.readdirSync(folder).length === 4);
    } finally {
      for (const c of clients) c.abort();
    }
    assert.deepEqual(await Promise.all(posts), Array(4).fill('AbortError'));
    await eventually(() => !fs.readdirSync(folder).length);
    assert.equal(exits, starts);
    assert.equal(starts, 2);
  });
});

test('stop waits for a cancelled converter to release files before the next store starts', async () => {
  let started = false, closed = false;
  await fixture((exe, args, options, cb) => {
    const child = new EventEmitter();
    fs.writeFileSync(args.at(-1), 'partial output');
    started = true;
    options.signal.addEventListener('abort', () => {
      cb(Object.assign(Error('cancel'), { code: 'ABORT_ERR' }));
      setTimeout(() => { closed = true; child.emit('close'); }, 75);
    });
    return child;
  }, async ({ base, dir, handle }) => {
    const ctrl = new AbortController();
    const body = new FormData();
    body.append('file', new Blob(['source']), 'input.mp4');
    const pending = fetch(base + '/api/media/gif', { method: 'POST', body, signal: ctrl.signal }).catch(e => e.name);
    await eventually(() => started);
    ctrl.abort();
    await pending;
    await handle.stop();
    assert.ok(closed);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'media-tmp')), []);
  });
});
