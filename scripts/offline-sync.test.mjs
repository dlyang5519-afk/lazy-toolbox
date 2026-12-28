import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  editClips,
  editSettings,
  flushChanges,
  hasPendingChanges,
  loadChanges,
  projectClips,
  projectSettings,
} from '../src/lib/pendingChanges.ts';
import { pruneNativeIds, reconcile } from '../src/lib/reminderJournal.ts';
import { normalizeSettings } from '../server/defaults.mjs';
import { initStore } from '../server/store.mjs';

async function withMemoryStorage(run) {
  const memory = new Map();
  const prev = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: (k) => (memory.has(k) ? memory.get(k) : null),
    setItem: (k, v) => memory.set(k, String(v)),
    removeItem: (k) => memory.delete(k),
  };
  try {
    return await run(memory);
  } finally {
    if (prev === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prev;
  }
}

function makeClip(id, overrides = {}) {
  return {
    id,
    kind: 'text',
    text: `clip-${id}`,
    fileName: null,
    storedName: null,
    mimeType: 'text/plain',
    size: 6,
    createdAt: 1000,
    expiresAt: 999999,
    pinned: false,
    source: 'manual',
    ...overrides,
  };
}

test('pendingChanges deep-merges dock settings and projects onto base', () => withMemoryStorage(() => {
  const base = normalizeSettings({ dock: { edge: 'left', widgets: { shelf: false, clipboard: true } } });
  const changes = loadChanges();
  editSettings(changes, { autoExpireDays: 30, dock: { widgets: { keepAwake: true } } });
  editSettings(changes, { dock: { triggerMode: 'click', widgets: { windowControl: false } } });

  const projected = projectSettings(base, changes);
  assert.equal(projected.autoExpireDays, 30);
  assert.equal(projected.dock.edge, 'left');
  assert.equal(projected.dock.triggerMode, 'click');
  assert.equal(projected.dock.widgets.shelf, false);
  assert.equal(projected.dock.widgets.clipboard, true);
  assert.equal(projected.dock.widgets.keepAwake, true);
  assert.equal(projected.dock.widgets.windowControl, false);

  const reloaded = loadChanges();
  assert.equal(reloaded.settings.autoExpireDays, 30);
  assert.equal(reloaded.settings.dock.widgets.keepAwake, true);
}));

test('pendingChanges projects edits/deletes safely and ignores prototype keys', () => withMemoryStorage(() => {
  const changes = loadChanges();
  editClips(changes, ['__proto__', 'toString', 'a'], { pinned: true });
  editClips(changes, ['a'], { text: 'cleaned' });
  editClips(changes, ['b'], null);
  editClips(changes, ['b'], { pinned: true }); // tombstone wins over later pin

  assert.equal(Object.hasOwn(changes.clips, '__proto__'), false);
  assert.equal(Object.hasOwn(changes.clips, 'toString'), false);

  const projected = projectClips([makeClip('a'), makeClip('b'), makeClip('c')], changes);
  assert.deepEqual(projected.map((c) => c.id), ['a', 'c']);
  assert.equal(projected[0].pinned, true);
  assert.equal(projected[0].text, 'cleaned');

  // Offline clear-all hides only unpinned ids known locally, preserving offline-pinned 'a' and unseen 'd'
  const unpinnedLocal = projected.filter((c) => !c.pinned).map((c) => c.id);
  editClips(changes, unpinnedLocal, null);
  const afterClear = projectClips([makeClip('a'), makeClip('b'), makeClip('c'), makeClip('d')], changes);
  assert.deepEqual(afterClear.map((c) => c.id), ['a', 'd']);
}));

test('flushChanges sends settings first, persists partial progress, handles 404, keeps in-flight edits and stops on origin change', async () => {
  await withMemoryStorage(async () => {
    const changes = loadChanges();
    const calls = [];
    editSettings(changes, { autoExpireDays: 14 });
    editClips(changes, ['c1'], { pinned: true });
    editClips(changes, ['c2'], null);
    editClips(changes, ['c3'], { text: 'v1' });

    // First flush: settings + c1 succeed, c2 throws 404 (acked), c3 throws network error
    await assert.rejects(() => flushChanges(changes, {
      updateSettings: async (patch) => {
        calls.push(['settings', patch.autoExpireDays]);
        return { settings: normalizeSettings(patch) };
      },
      updateClip: async (id, edit) => {
        calls.push(['update', id, edit]);
        if (id === 'c1') {
          // User deletes c1 while pin request is in flight
          editClips(changes, ['c1'], null);
          return {};
        }
        throw new Error('network down');
      },
      deleteClip: async (id) => {
        calls.push(['delete', id]);
        if (id === 'c2') throw Object.assign(new Error('not found'), { status: 404 });
      },
    }));

    assert.deepEqual(calls[0], ['settings', 14]);
    const afterFail = loadChanges();
    assert.equal(afterFail.settings, undefined);
    assert.equal(afterFail.clips.c2, undefined);
    assert.equal(afterFail.clips.c1, null);
    assert.deepEqual(afterFail.clips.c3, { text: 'v1' });

    // Next flush with shouldStop flipping true after first call leaves remaining untouched
    let stopped = false;
    const stopRes = await flushChanges(changes, {
      updateSettings: async () => ({}),
      updateClip: async () => ({}),
      deleteClip: async () => { stopped = true; },
    }, () => stopped);
    assert.equal(stopRes.clipsUpdated, false);
    assert.equal(afterFail.clips.c1, null);
    assert.equal(hasPendingChanges(changes), true);

    // Final flush completes c3
    const finalRes = await flushChanges(changes, {
      updateSettings: async () => ({}),
      updateClip: async () => ({}),
      deleteClip: async () => ({}),
    });
    assert.equal(finalRes.clipsUpdated, true);
    assert.equal(hasPendingChanges(changes), false);
    assert.equal(hasPendingChanges(loadChanges()), false);
  });
});

test('reminderJournal reconcile never downgrades revision and pruneNativeIds keeps pending ids', () => {
  const current = {
    reminders: [{ id: 'r1', title: 'Fresh', type: 'med', enabled: true, times: ['09:00'], createdAt: 1 }],
    waterLogs: { '2028-01-01': 3 },
    revision: 5,
    pending: [{ opId: 'op_pending', kind: 'water', dateKey: '2028-01-01', delta: 1, ts: 100 }],
    nativeIds: Array.from({ length: 80 }, (_, i) => `old_${i}`).concat(['op_pending']),
  };

  const reconciled = reconcile(
    current,
    { reminders: [], waterLogs: { '2028-01-01': 1 }, revision: 3 },
    ['old_0']
  );
  assert.equal(reconciled.revision, 5);
  assert.equal(reconciled.reminders.length, 1);
  assert.equal(reconciled.waterLogs['2028-01-01'], 3);
  assert.equal(reconciled.pending.length, 1);

  const acked = reconcile(
    current,
    { reminders: current.reminders, waterLogs: { '2028-01-01': 4 }, revision: 6 },
    ['op_pending']
  );
  assert.equal(acked.revision, 6);
  assert.equal(acked.pending.length, 0);
  assert.equal(acked.waterLogs['2028-01-01'], 4);

  const pruned = pruneNativeIds({ ...current, nativeIds: ['op_pending', ...Array.from({ length: 80 }, (_, i) => `n_${i}`)] });
  assert.ok(pruned.nativeIds.includes('op_pending'));
  assert.equal(pruned.nativeIds.length, 65);
});

test('server clip opId prevents openOnPc replay, prevents resurrection after delete, and honors settings order', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lazybox-clipop-'));
  const before = process.env.LAZYBOX_DATA_DIR;
  process.env.LAZYBOX_DATA_DIR = dir;
  const openedUrls = [];
  let handle;
  try {
    const { startServer } = await import('../server/index.mjs');
    handle = await startServer({
      isolated: true,
      port: 0,
      dataDir: dir,
      onNativeNotify() {},
      onOpenOnPc: (url) => openedUrls.push(url),
    });
    const base = `http://127.0.0.1:${handle.port}`;

    // 1. Text opId dedupe + single openOnPc + non-resurrection across delete and restart
    const textPayload = {
      text: 'https://example.com/item?utm_source=test&p=2',
      source: 'android-share',
      openOnPc: true,
      opId: 'share_op_1',
    };
    const r1 = await fetch(`${base}/api/clips/text`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(textPayload),
    }).then((r) => r.json());
    assert.ok(r1.clip?.id);
    assert.equal(openedUrls.length, 1);

    const r2 = await fetch(`${base}/api/clips/text`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(textPayload),
    }).then((r) => r.json());
    assert.equal(r2.deduplicated, true);
    assert.equal(r2.deleted, false);
    assert.equal(r2.clip.id, r1.clip.id);
    assert.equal(openedUrls.length, 1);

    assert.equal((await fetch(`${base}/api/clips/${r1.clip.id}`, { method: 'DELETE' })).status, 200);
    initStore(dir);

    const r3 = await fetch(`${base}/api/clips/text`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(textPayload),
    }).then((r) => r.json());
    assert.equal(r3.deduplicated, true);
    assert.equal(r3.deleted, true);
    assert.equal(r3.clip, null);
    assert.equal(openedUrls.length, 1);
    assert.equal(handle.getClips().length, 0);

    // 2. Upload opId dedupe + temp file cleanup + non-resurrection after delete
    const sendUpload = () => {
      const fd = new FormData();
      fd.append('opId', 'upload_op_1');
      fd.append('file', new Blob(['hello-bytes'], { type: 'text/plain' }), 'note.txt');
      return fetch(`${base}/api/clips/upload`, { method: 'POST', body: fd }).then((r) => r.json());
    };
    const u1 = await sendUpload();
    assert.ok(u1.clip?.storedName);
    const uploadsBefore = fs.readdirSync(handle.getUploadsDir());
    assert.equal(uploadsBefore.length, 1);

    const u2 = await sendUpload();
    assert.equal(u2.deduplicated, true);
    assert.equal(u2.deleted, false);
    assert.equal(u2.clip.id, u1.clip.id);
    assert.equal(fs.readdirSync(handle.getUploadsDir()).length, 1);

    assert.equal((await fetch(`${base}/api/clips/${u1.clip.id}`, { method: 'DELETE' })).status, 200);
    initStore(dir);

    const u3 = await sendUpload();
    assert.equal(u3.deduplicated, true);
    assert.equal(u3.deleted, true);
    assert.equal(u3.clip, null);
    assert.equal(fs.readdirSync(handle.getUploadsDir()).length, 0);

    // 3. Settings before queued clip creation determines expiresAt
    await fetch(`${base}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ autoExpireDays: 30 }),
    });
    const tBefore = Date.now();
    const afterSet = await fetch(`${base}/api/clips/text`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'after-30d-setting', opId: 'exp_30d_1' }),
    }).then((r) => r.json());
    const days = (afterSet.clip.expiresAt - tBefore) / 86_400_000;
    assert.ok(days > 29.9 && days < 30.1, `expected ~30d expiry, got ${days}`);
  } finally {
    await handle?.stop();
    if (before === undefined) delete process.env.LAZYBOX_DATA_DIR;
    else process.env.LAZYBOX_DATA_DIR = before;
    if (path.dirname(dir) === os.tmpdir() && path.basename(dir).startsWith('lazybox-clipop-')) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});
