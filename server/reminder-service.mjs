import { applyBatch, validId, validDate, validSlot, reminderFields } from './protocol.mjs';
import { createId, readDb, mutateDb, getLocalDateKey } from './store.mjs';

export function snapshot(db = readDb()) {
  const { reminders, waterLogs, revision } = db;
  return { reminders, waterLogs, revision };
}

// Old clients have no operation log. Import only new IDs, checkins and water maxima.
function mergeLegacy(db, legacy) {
  for (const [day, n] of Object.entries(legacy.waterLogs || {})) {
    if (validDate(day) && Number.isSafeInteger(n) && n > (db.waterLogs[day] || 0)) db.waterLogs[day] = n;
  }
  for (const item of legacy.reminders || []) {
    if (!validId(item?.id) || db.deletedReminders[item.id]) continue;
    let rem = db.reminders.find(r => r.id === item.id);
    if (!rem) {
      rem = reminderFields(item, null, item.id, Date.now());
      db.reminders.push(rem);
    }
    rem.checkins ||= {};
    for (const [slot, ts] of Object.entries(item.checkins || {})) {
      if (validSlot(rem, slot) && Number.isSafeInteger(ts) && ts > (rem.checkins[slot] || 0)) rem.checkins[slot] = ts;
    }
  }
  db.revision++;
}

export function reminderService({ broadcast, onReminderResolved }) {
  function commit(actions, legacy) {
    if (!Array.isArray(actions) || actions.length > 1000) throw Error('无效的同步批次');
    if (!legacy && actions.every(a => validId(a?.opId) && Object.hasOwn(readDb().appliedActions, a.opId))) {
      return snapshot();
    }
    let events;
    mutateDb(db => {
      if (legacy) mergeLegacy(db, legacy);
      events = applyBatch(db, actions).resolved;
    });
    broadcast('reminders:changed', { at: Date.now(), revision: readDb().revision });
    for (const event of events) {
      broadcast('reminder:resolved', event);
      onReminderResolved?.(event);
    }
    return snapshot();
  }

  function perform(kind, reminderId, fields = {}) {
    const action = { kind, reminderId, ...fields, ts: Date.now(), opId: fields.opId || createId('op') };
    commit([action]);
    return readDb().reminders.find(r => r.id === reminderId);
  }

  function logWaterQuick(delta = 1, date = getLocalDateKey(), opId) {
    perform('water', undefined, { delta, dateKey: date, opId });
    return { date, count: readDb().waterLogs[date] };
  }
  return {
    commit, perform, logWaterQuick,
    checkinReminderSlot: (id, slotKey) => perform('checkin', id, { slotKey }),
    createQuickReminder: ({ title, targetDate, time }) => perform('create', createId('rem'), {
      patch: { title: title || '临时提醒', type: 'bill', note: '来自快启面板一句话提醒',
        cycle: 'once', targetDate: targetDate || getLocalDateKey(), time: time || '12:00', remindDaysBefore: 0 },
    }),
  };
}
