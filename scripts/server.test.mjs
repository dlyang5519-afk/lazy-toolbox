import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isolatedServer } from './isolated-server.mjs';
import { initStore, readDb, mutateDb, cleanupExpiredClips } from '../server/store.mjs';
import { publicRequest } from '../server/push-request.mjs';
import { localAccess } from '../server/access.mjs';

test('home LAN, Capacitor, host and browser origin policy', () => {
  function access(headers, remote = '127.0.0.2') {
    let status = 200;
    const socket = { remoteAddress: remote, localAddress: '127.0.0.1', localPort: 4000 };
    const res = { status(n) { status = n; return this; }, json() {}, vary() {}, setHeader() {} };
    localAccess({ headers: { host: '127.0.0.1:4000', ...headers }, socket, method: 'GET' }, res, () => {});
    return status;
  }
  assert.equal(access({ origin: 'http://127.0.0.1:4000' }), 200);
  assert.equal(access({ origin: 'https://localhost', 'sec-fetch-site': 'cross-site' }, [192,168,1,2].join('.')), 200);
  assert.equal(access({ host: 'example.org:4000' }), 403);
  assert.equal(access({ origin: 'null' }), 403);
  assert.equal(access({ 'sec-fetch-site': 'cross-site' }), 403);
  assert.equal(access({}, '203.0.113.9'), 403);
});

test('push rejects private targets before network access', () => {
  for (const url of ['file:///test', 'http://127.0.0.1', 'http://[::1]', 'http://169.254.169.254/']) {
    assert.throws(() => publicRequest(url, {}));
  }
});

test('HTTP, persistent idempotency and rollback', async t => isolatedServer(async ({ base, handle, dir }) => {
  const post = (route, data) => fetch(base + route, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  await t.test('external origin cannot read clipboard, open URLs or change settings', async () => {
    for (const route of ['/api/clips', '/api/events', '/api/bootstrap', '/api/settings', '/api/clips/text']) {
      const response = await fetch(base + route, { headers: { Origin: 'https://example.org' } });
      assert.equal(response.status, 403);
      assert.equal(response.headers.get('access-control-allow-origin'), null);
    }
    const preflight = await fetch(base + '/api/settings', { method: 'OPTIONS', headers: { Origin: 'https://localhost' } });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://localhost');
  });
  await t.test('HTML and SVG uploads only download as sandboxed bytes', async () => {
    for (const type of ['text/html','image/svg+xml']) {
      const form = new FormData();
      form.append('file', new Blob(['fixture'], { type }), 'test.svg');
      const { clip } = await fetch(base + '/api/clips/upload', { method: 'POST', body: form }).then(r => r.json());
      const res = await fetch(base + '/uploads/' + clip.storedName);
      assert.match(res.headers.get('content-disposition'), /^attachment/);
      assert.equal(res.headers.get('content-type'), 'application/octet-stream');
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      assert.match(res.headers.get('content-security-policy'), /sandbox/);
      assert.equal(await res.text(), 'fixture');
    }
  });
  await t.test('read paths never rewrite the database', async () => {
    const original = fs.renameSync;
    let calls = 0;
    try {
      fs.renameSync = (...args) => { calls++; return original(...args); };
      for (const route of ['/api/clips', '/api/bootstrap', '/api/reminders']) {
        assert.equal((await fetch(base + route)).status, 200);
      }
      assert.equal(calls, 0);
    } finally { fs.renameSync = original; }
  });
  await t.test('a lost HTTP reply and restart cannot apply the same action twice', async () => {
    const action = { kind: 'water', opId: 'id_1', ts: Date.now(), dateKey: '2028-01-01', delta: 1 };
    const send = () => post('/api/sync/offline', { actions: [action] }).then(r => r.json());
    const a = await send();
    initStore(dir);
    const b = await send();
    assert.deepEqual(a, b);
    assert.equal(b.waterLogs[action.dateKey], 1);
    assert.deepEqual(b.acknowledged, [action.opId]);
    const bad = await post('/api/sync/offline', { actions: [{ ...action, opId: 'new' }, {}] });
    assert.equal(bad.status, 400);
    assert.equal(readDb().waterLogs[action.dateKey], 1);
  });
  await t.test('offline delete persists through old snapshot merges', async () => {
    const rem = handle.createQuickReminder({ title: 'test', time: '12:00' });
    await post('/api/sync/offline', { actions: [
      { kind: 'delete', opId: 'del_1', reminderId: rem.id, ts: Date.now() },
    ] });
    initStore(dir);
    const state = await post('/api/sync/offline', { reminders: [rem] }).then(r => r.json());
    assert.equal(state.reminders.some(r => r.id === rem.id), false);
  });
  await t.test('atomic writes retry transient Windows locks and roll back permanent failure', () => {
    const original = fs.renameSync;
    let tries = 0;
    try {
      fs.renameSync = (...args) => {
        if (++tries < 3) throw Object.assign(Error('busy'), { code: 'EPERM' });
        return original(...args);
      };
      mutateDb(db => { db.settings.autoExpireDays = 33; });
      assert.equal(tries, 3);
      fs.renameSync = () => { throw Error('disk full'); };
      assert.throws(() => mutateDb(db => { db.settings.autoExpireDays = 11; }));
      assert.equal(readDb().settings.autoExpireDays, 33);
      assert.ok(!fs.readdirSync(dir).some(f => f.endsWith('.tmp')));
    } finally { fs.renameSync = original; }
  });
  await t.test('expiry removes only unpinned files after a successful commit', async () => {
    const file = await handle.saveLocalFileClip(path.join(dir, 'sample.apk'));
    const pinned = await handle.saveLocalFileClip(path.join(dir, 'sample.apk'));
    mutateDb(db => { db.clips[0].pinned = true; db.clips[0].expiresAt = db.clips[1].expiresAt = 1; });
    assert.equal(cleanupExpiredClips(), 1);
    assert.ok(!fs.existsSync(path.join(handle.getUploadsDir(), file.storedName)));
    assert.ok(fs.existsSync(path.join(handle.getUploadsDir(), pinned.storedName)));
  });
}));
