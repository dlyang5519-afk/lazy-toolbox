import test from 'node:test';
import assert from 'node:assert/strict';
import { applyAction, reminderFields } from '../server/protocol.mjs';
import { collectDue } from '../server/schedule.mjs';
import { reminderService } from '../server/reminder-service.mjs';
import { isolatedServer } from './isolated-server.mjs';
import { readDb, initStore, mutateDb } from '../server/store.mjs';

const reminder = (type, config) => reminderFields({ type, ...config }, null, type, 1);
const slotKey = '2026-11-01|09:00';
const time = raw => new Date('2026-11-01T' + raw + ':00-05:00');

test('DST fallback never produces an expired deadline or redelivers a repeated wall minute', () => {
  const previous = process.env.TZ;
  process.env.TZ = 'America/New_York';
  try {
    const now = time('01:10');
    assert.equal(now.getHours(), 1);
    for (const rem of [
      reminder('med', { times: ['01:30'] }),
      reminder('bill', { time: '01:30', dayOfMonth: 1 }),
      reminder('water', { startTime: '01:30' }),
    ]) {
      const db = { reminders: [rem] };
      const pending = collectDue(db, now);
      assert.equal(pending.nextAt, +time('01:30'), rem.type);
      assert.equal(collectDue(db, time('01:30')).dueEvents.length, 1);
      const repeated = collectDue(db, now);
      assert.ok(repeated.nextAt > +now);
      assert.equal(collectDue(db, time('01:30')).dueEvents.length, 0);
    }
    const bornInFold = reminderFields({ times: ['01:30'] }, null, 'fold', +now);
    assert.equal(collectDue({ reminders: [bornInFold] }, time('01:30')).dueEvents.length, 1);
    for (const [zone, input] of [['America/New_York', '2026-11-01T01:01:00-05:00'],
      ['Australia/Lord_Howe', '2026-04-05T01:31:00+10:30']]) {
      process.env.TZ = zone;
      const start = new Date(input);
      for (let m = start.getMinutes() + 1; m < 60; m++) {
        const hm = '01:' + String(m).padStart(2, '0');
        const db = { reminders: [reminder('med', { times: [hm] })] };
        const { nextAt } = collectDue(db, start);
        assert.equal(nextAt, +start + (m - start.getMinutes()) * 60_000);
        assert.equal(collectDue(db, new Date(nextAt)).dueEvents.length, 1);
        assert.equal(collectDue(db, new Date(nextAt + 1)).dueEvents.length, 0);
      }
    }
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

test('a water window spanning midnight stays active on both sides and sleeps during the day', () => {
  const rem = reminder('water', { startTime: '22:00', endTime: '05:30', intervalMinutes: 30 });
  const db = { reminders: [rem], waterLogs: {} };
  const at = (d, h, m) => new Date(2028, 1, d, h, m);
  assert.equal(collectDue(db, at(28, 23, 50)).dueEvents.length, 1);
  assert.equal(collectDue(db, at(29, 0, 0)).nextAt, +at(29, 0, 20));
  assert.equal(collectDue(db, at(29, 0, 20)).dueEvents.length, 1);
  const day = collectDue(db, at(29, 7, 0));
  assert.deepEqual(day.dueEvents, []);
  assert.equal(day.nextAt, +at(29, 22, 0));
});

test('an Android zero-count migration cannot masquerade as a new drink and dismiss a snooze', () => {
  const rem = reminder('water');
  const db = { reminders: [rem], waterLogs: {} };
  applyAction(db, { opId: 'later', kind: 'snooze', reminderId: 'water', slotKey, ts: 100 });
  const action = { opId: 'legacy', kind: 'water', dateKey: '2026-11-01', delta: 1, ts: 200, legacyCount: 0 };
  assert.equal(applyAction(db, action), undefined);
  assert.equal(rem.snoozedUntil, 600100);
  assert.equal(rem.lastDrinkAt, undefined);
  assert.throws(() => applyAction(db, { ...action, legacyCount: -1 }));
  assert.throws(() => applyAction(db, { ...action, legacyCount: 1.2 }));
  assert.equal(db.waterLogs[action.dateKey], 0);
});

test('out-of-order edits preserve later decisions and independent older fields', () => {
  const db = { reminders: [reminder('med')] };
  const edit = (ts, patch) => applyAction(db, { opId: 'edit' + ts, ts, reminderId: 'med', kind: 'update', patch });
  edit(300, { enabled: false, title: 'new' });
  edit(200, { enabled: true, title: 'stale', note: 'independent note' });
  assert.equal(db.reminders[0].title, 'new');
  assert.equal(db.reminders[0].enabled, false);
  assert.equal(db.reminders[0].note, 'independent note');
  edit(400, { enabled: true });
  applyAction(db, { opId: 'alarm', reminderId: 'med', kind: 'snooze', ts: 250, slotKey });
  assert.ok(!db.reminders[0].snoozedUntil);
});

test('reordered snoozes and confirmations are isolated by slot, including after restart', () => {
  const data = { reminders: [reminder('med', { times: ['09:00', '10:00'] })] };
  const gesture = (ts, kind, overrides) => applyAction(data, {
    opId: 'slot' + ts, reminderId: 'med', slotKey, kind, ts, ...overrides,
  });
  gesture(300, 'snooze');
  data.reminders = JSON.parse(JSON.stringify(data.reminders));
  gesture(200, 'checkin');
  gesture(100, 'checkin', { slotKey: '2026-11-01|10:00' });
  const rem = data.reminders[0];
  assert.equal(rem.snoozedUntil, 600300);
  assert.equal(rem.checkins[slotKey], undefined);
  assert.equal(rem.checkins['2026-11-01|10:00'], 100);
  gesture(400, 'checkin');
  assert.ok(!rem.snoozedUntil);
});

test('legacy snapshots cannot undo a newer uncheck or wake the scheduler on a no-op replay', () =>
  isolatedServer(async ({ dir }) => {
    const events = [];
    const { commit } = reminderService({ broadcast: e => events.push(e) });
    const action = { opId: 'undo', reminderId: 'rem_med_daily', slotKey, kind: 'checkin', ts: 500, done: false };
    commit([action]);
    initStore(dir);
    const legacy = ts => ({ reminders: [{ id: action.reminderId, checkins: { [slotKey]: ts } }] });
    const before = readDb();
    const count = events.length;
    const replay = commit([], legacy(400));
    assert.equal(replay.reminders.find(r => r.id === action.reminderId).checkins[slotKey], undefined);
    assert.ok(readDb() === before);
    assert.equal(events.length, count);
    const merged = commit([], legacy(600));
    assert.equal(merged.reminders.find(r => r.id === action.reminderId).checkins[slotKey], 600);
    assert.equal(merged.revision, before.revision + 1);
    assert.equal(commit([], legacy(600)).revision, merged.revision);
  }));

test('a burst of invalidations schedules one immediate scan, without postponing it', t =>
  isolatedServer(async () => {
    const timers = t.mock.method(globalThis, 'setTimeout');
    for (let i = 0; i < 12; i++) mutateDb(db => { db.reminders[0].note = 'note' + i; }, ['reminders']);
    const immediate = timers.mock.calls.filter(call => call.arguments[1] === 0);
    assert.equal(immediate.length, 1);
  }));

test('a failed desktop listener cannot invalidate a committed batch or suppress the next resolution', t =>
  isolatedServer(async () => {
    t.mock.method(console, 'warn', () => {});
    const seen = [];
    const { commit } = reminderService({ broadcast() {}, onReminderResolved(event) {
      seen.push(event.slotKey);
      if (seen.length === 1) throw Error('window closed');
    } });
    const slots = [slotKey, '2026-11-01|21:00'];
    const actions = slots.map((key, i) => ({ opId: 'done' + i, reminderId: 'rem_med_daily',
      kind: 'checkin', ts: 500 + i, slotKey: key }));
    commit(actions);
    commit(actions);
    assert.deepEqual(seen, slots);
  }));
