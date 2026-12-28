import test from 'node:test';
import assert from 'node:assert/strict';
import { applyAction, applyBatch, reminderFields, validSlot } from '../server/protocol.mjs';
import { getDefaultDb, normalizeSettings } from '../server/defaults.mjs';
import { collectDue, getBillDueSummary } from '../server/schedule.mjs';
import { append, reconcile, openJournal, persist } from '../src/lib/reminderJournal.ts';

const day = '2028-02-29';
const now = new Date(2028, 1, 29, 11, 15);
const water = { opId: 'widget_A', kind: 'water', ts: +now, dateKey: day, delta: 1 };
const fresh = () => ({ ...getDefaultDb(), reminders: [] });
const make = (type, data) => reminderFields({ type, ...data }, null, type, +now - 86400000);

test('deep settings migration preserves toggles, adds widgets and clamps ratios', () => {
  const base = normalizeSettings({ dock: { widgets: { shelf: false }, edge: 'left' } });
  const next = normalizeSettings({ dock: { yRatio: 9, widgets: { keepAwake: true } } }, base);
  assert.equal(next.dock.yRatio, 0.88);
  assert.equal(next.dock.widgets.windowControl, true);
  assert.equal(next.dock.widgets.keepAwake, true);
  assert.equal(next.dock.widgets.shelf, false);
  assert.equal(next.dock.edge, 'left');
});

test('native POST, JS replay and simultaneous PC log count exactly once each', () => {
  const db = fresh();
  applyBatch(db, [water, { ...water, opId: 'dock_B' }]);
  assert.equal(applyBatch(db, [water]).changed, false);
  applyBatch(db, [{ ...water, opId: 'minus', delta: -1 }]);
  assert.equal(db.waterLogs[day], 1);
  assert.equal(db.revision, 2);
});

test('restart preserves edits made while HTTP was in flight', () => {
  const memory = new Map();
  globalThis.localStorage = { getItem: k => memory.get(k), setItem: (k,v) => memory.set(k,v),
    removeItem: k => memory.delete(k) };
  try {
    const a = append(openJournal(fresh()), water, water);
    assert.equal(append(a, water, water), a);
    const b = append(a, { kind: 'water', dateKey: day, delta: 1 });
    persist(b);
    const restored = openJournal(fresh());
    const next = reconcile(restored, { reminders: [], waterLogs: { [day]: 5 }, revision: 2 }, [water.opId]);
    assert.equal(next.pending.length, 1);
    assert.equal(next.waterLogs[day], 6);
    assert.equal(append(next, water, water), next);
  } finally { delete globalThis.localStorage; }
});

test('offline edit, uncheck, delete and late re-creation respect tombstones', () => {
  const db = fresh();
  const act = (kind, data) => applyAction(db, { kind, reminderId: 'r', opId: kind, ts: +now, ...data });
  act('create', { patch: { title: 'A' } });
  act('checkin', { slotKey: day + '|09:00' });
  act('update', { patch: { title: 'B', checkins: {} } });
  assert.equal(db.reminders[0].title, 'B');
  assert.equal(db.reminders[0].checkins[day + '|09:00'], +now);
  act('checkin', { slotKey: day + '|09:00', done: false });
  assert.deepEqual(db.reminders[0].checkins, {});
  act('delete');
  act('create');
  act('update');
  assert.equal(db.reminders.length, 0);
});

test('leap year, cross-year advance notice and once use the actual due cycle', () => {
  const monthly = make('bill', { dayOfMonth: 31 });
  assert.equal(monthly.remindDaysBefore, 2);
  assert.equal(getBillDueSummary(monthly, now).daysLeft, 0);
  const next = make('bill', { dayOfMonth: 1, remindDaysBefore: 2 });
  assert.equal(getBillDueSummary(next, new Date(2028,11,31)).cycleKey, '2029-01');
  const once = make('bill', { cycle: 'once', targetDate: day, remindDaysBefore: 0 });
  assert.equal(once.remindDaysBefore, 0);
  assert.ok(validSlot(once, day) && !validSlot(monthly, day + '|bill'));
  assert.equal(getBillDueSummary(make('bill', { cycle: 'once', targetDate: '2027-02-29' }), now), null);
  monthly.checkins['2028-02'] = 1;
  const db = { reminders: [monthly, once] };
  assert.deepEqual(collectDue(db, now).dueEvents.map(e => e.slotKey), [day]);
  assert.equal(collectDue(db, now).changed, false);
});

test('resume catches multiple missed slots without replaying a future or checked dose', () => {
  const med = make('med', { times: ['09:00', '09:00', '09:30', '10:00', '14:00'] });
  med.checkins[day + '|09:30'] = 1;
  const db = { reminders: [med] };
  assert.deepEqual(collectDue(db, now).dueEvents.map(e => e.slotKey), [day + '|09:00', day + '|10:00']);
  assert.deepEqual(collectDue(db, now).dueEvents, []);
});

test('snooze survives another checkin, uses absolute time and fires once offline', () => {
  const med = make('med', { times: ['09:00', '10:00'] });
  const db = { reminders: [med] };
  const action = { kind: 'snooze', opId: 'abc', ts: +now, reminderId: 'med', slotKey: day + '|09:00' };
  applyAction(db, action);
  applyAction(db, { ...action, kind: 'checkin', slotKey: day + '|10:00' });
  assert.deepEqual(collectDue(db, now).dueEvents, []);
  assert.equal(collectDue(db, new Date(+now + 600000)).dueEvents[0].slotKey, action.slotKey);
  assert.equal(collectDue(db, new Date(+now + 700000)).changed, false);
});

test('invalid numbers, prototype keys and malformed times never enter the state', () => {
  const db = fresh();
  for (const data of [{ opId: '__proto__' }, { dateKey: '2027-02-29' }, { delta: Infinity }, { delta: null }]) {
    assert.throws(() => applyBatch(db, [{ ...water, ...data }]));
  }
  assert.deepEqual(make('med', { times: ['23:60', {}, '08:09'] }).times, ['08:09']);
  assert.equal(make('bill', { remindDaysBefore: 'oops' }).remindDaysBefore, 2);
});
