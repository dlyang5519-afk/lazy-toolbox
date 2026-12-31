import { applyBatch, validId, validDate, validSlot, markChecked, reminderFields } from './protocol.mjs';
import { createId, readDb, mutateDb, getLocalDateKey } from './store.mjs';

export function snapshot(db = readDb()) {
  const { reminders, waterLogs, revision } = db;
  return { reminders, waterLogs, revision };
}

// Old clients have no operation log. Import only new IDs, checkins and water maxima.
function mergeLegacy(db, legacy, events) {
  let changed = false;
  for (const [day, n] of Object.entries(legacy.waterLogs || {})) {
    if (validDate(day) && Number.isSafeInteger(n) && n > (db.waterLogs[day] || 0)) {
      db.waterLogs[day] = n;
      changed = true;
    }
  }
  const byId = new Map(db.reminders.map(rem => [rem.id, rem]));
  for (const item of legacy.reminders || []) {
    if (!validId(item?.id) || db.deletedReminders[item.id]) continue;
    let rem = byId.get(item.id);
    if (!rem) {
      rem = reminderFields(item, null, item.id, Date.now());
      db.reminders.push(rem);
      byId.set(rem.id, rem);
      changed = true;
    }
    for (const [slot, ts] of Object.entries(item.checkins || {})) {
      if (!validSlot(rem, slot) || !Number.isSafeInteger(ts) || ts > 8640000000000000 ||
          ts <= Math.max(rem.checkins?.[slot] || 0, rem.slotTimes?.[slot] || 0)) continue;
      markChecked(rem, slot, ts);
      events.push({ reminderId: rem.id, type: rem.type, slotKey: slot, at: ts });
      changed = true;
    }
  }
  return changed;
}

export function reminderService({ broadcast, onReminderResolved }) {
  function commit(actions, legacy) {
    if (!Array.isArray(actions) || actions.length > 1000) throw Error('无效的同步批次');
    if (!legacy && actions.every(a => validId(a?.opId) && Object.hasOwn(readDb().appliedActions, a.opId))) {
      return snapshot();
    }
    const events = [];
    const committed = mutateDb(db => {
      const imported = legacy && mergeLegacy(db, legacy, events);
      const { changed, resolved } = applyBatch(db, actions);
      if (!changed && !imported) return false;
      if (!changed) db.revision++;
      events.push(...resolved);
    }, ['reminders', 'waterLogs', 'appliedActions', 'deletedReminders']);
    if (committed === false) return snapshot();
    broadcast('reminders:changed', { at: Date.now(), revision: readDb().revision });
    for (const event of events) {
      broadcast('reminder:resolved', event);
      try { onReminderResolved?.(event); }
      catch (err) { console.warn('[reminders] resolution:', err.message); }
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
