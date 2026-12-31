// One action per user gesture. The server persists the action ID and mutation together.
const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const key = /^[a-z0-9_-]{1,128}$/i;
export const validId = id => typeof id === 'string' && key.test(id) && !(id in Object.prototype);
export function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(+date) && date.toISOString().startsWith(value);
}

const range = (n, min, max, fallback) =>
  n == null || n === '' || !Number.isFinite(Number(n)) ? fallback : Math.min(max, Math.max(min, Math.trunc(n)));
const hm = (value, fallback) => typeof value === 'string' && clock.test(value) ? value : fallback;
const editable = ['enabled', 'title', 'note', 'times', 'intervalMinutes', 'dailyGoal', 'startTime',
  'endTime', 'cycle', 'dayOfMonth', 'remindDaysBefore', 'targetDate', 'time'];

export function reminderFields(input, previous, id, ts) {
  const data = { ...previous, ...input };
  const type = previous?.type || (['bill', 'water'].includes(data.type) ? data.type : 'med');
  const rem = {
    ...(previous || { createdAt: ts, checkins: {}, firedKeys: {}, snoozedUntil: null }),
    id, type, enabled: data.enabled !== false,
    title: String(data.title || '').trim() || previous?.title ||
      ({ med: '吃药提醒', water: '喝水提醒', bill: '到期提醒' })[type],
    note: String(data.note || '').trim(),
  };
  if (type === 'med') {
    const times = Array.isArray(data.times) ? data.times.filter(t => hm(t, '')) : [];
    rem.times = times.length ? [...new Set(times)].sort() : ['09:00'];
  } else if (type === 'water') {
    rem.intervalMinutes = range(data.intervalMinutes, 15, 480, 90);
    rem.dailyGoal = range(data.dailyGoal, 1, 30, 8);
    rem.startTime = hm(data.startTime, '09:00');
    rem.endTime = hm(data.endTime, '22:00');
    if (!previous || (!previous.enabled && rem.enabled)) rem.lastFiredAt = ts;
  } else {
    rem.cycle = data.cycle === 'once' ? 'once' : 'monthly';
    rem.dayOfMonth = range(data.dayOfMonth, 1, 31, 1);
    rem.remindDaysBefore = range(data.remindDaysBefore, 0, 30, 2);
    rem.targetDate = validDate(data.targetDate) ? data.targetDate : '';
    rem.time = hm(data.time, '10:00');
  }
  if (!rem.enabled) clearSnooze(rem);
  else if (rem.snoozes || rem.snoozedUntil) {
    const pending = Object.entries(snoozes(rem)).filter(([slot]) => validSlot(rem, slot));
    saveSnoozes(rem, Object.fromEntries(pending));
  }
  return rem;
}

export function validSlot(rem, slot) {
  if (typeof slot !== 'string') return false;
  if (rem.type === 'bill') return rem.cycle === 'once'
    ? validDate(slot) && slot === rem.targetDate
    : /^\d{4}-(0[1-9]|1[0-2])$/.test(slot);
  const [day, time] = slot.split('|');
  return slot.length === 16 && validDate(day) && clock.test(time) &&
    (rem.type === 'water' || rem.times?.includes(time));
}

export function snoozes(rem) {
  if (rem.snoozes) return rem.snoozes;
  return rem.snoozeSlotKey && rem.snoozedUntil ? { [rem.snoozeSlotKey]: rem.snoozedUntil } : {};
}

// Keep the nearest pending slot readable by 1.1 clients.
export function saveSnoozes(rem, entries) {
  let nearest = null;
  for (const slot of Object.keys(entries)) {
    if (!nearest || entries[slot] < entries[nearest]) nearest = slot;
  }
  rem.snoozes = entries;
  rem.snoozeSlotKey = nearest;
  rem.snoozedUntil = entries[nearest] || null;
}

export function clearSnooze(rem, slot = '') {
  const remaining = slot ? { ...snoozes(rem) } : {};
  delete remaining[slot];
  saveSnoozes(rem, remaining);
}

export function markChecked(rem, slot, ts) {
  (rem.checkins ||= {})[slot] = ts;
  if (rem.slotTimes) delete rem.slotTimes[slot];
  if (rem.snoozes?.[slot] || rem.snoozeSlotKey === slot) clearSnooze(rem, slot);
}

export function applyAction(state, action) {
  const { kind, ts, reminderId: id, slotKey, dateKey, delta, patch } = action;
  if (!Number.isSafeInteger(ts) || ts < 1 || ts > 8640000000000000 || !validId(action.opId)) throw Error('无效操作标识');
  if (kind === 'water') {
    if (!validDate(dateKey) || !Number.isSafeInteger(delta) || Math.abs(delta) > 100) throw Error('无效饮水记录');
    const count = Number(state.waterLogs[dateKey] || 0);
    if (action.legacyCount != null) {
      if (!Number.isSafeInteger(action.legacyCount) || action.legacyCount < 0) throw Error('无效饮水记录');
      state.waterLogs[dateKey] = Math.max(count, action.legacyCount);
      return;
    }
    state.waterLogs[dateKey] = Math.max(0, count + delta);
    if (delta > 0) {
      for (const rem of state.reminders) {
        if (rem.type !== 'water') continue;
        rem.lastDrinkAt = Math.max(rem.lastDrinkAt || 0, ts);
        rem.lastFiredAt = Math.max(rem.lastFiredAt || 0, ts);
        if ((rem.snoozedAt || 0) <= ts) clearSnooze(rem);
      }
      return { type: 'water', at: ts };
    }
    return;
  }
  if (!validId(id) || !['create', 'update', 'delete', 'checkin', 'snooze'].includes(kind)) {
    throw Error('无效提醒操作');
  }
  const index = state.reminders.findIndex(r => r.id === id);
  const rem = state.reminders[index];
  if (kind === 'delete') {
    if (rem) state.reminders.splice(index, 1);
    if (state.deletedReminders) state.deletedReminders[id] = ts;
    return { reminderId: id, type: rem?.type, at: ts };
  }
  if (kind === 'create') {
    if (!rem && !state.deletedReminders?.[id]) state.reminders.push(reminderFields(patch, null, id, ts));
    return;
  }
  if (!rem) return; // A concurrent delete wins over an old edit or alarm.
  if (kind === 'update') {
    // A delayed title edit must not re-enable a disabled reminder, but an
    // unrelated offline note still belongs to the user.
    const changes = {};
    const editedAt = { ...rem.editedAt };
    for (const key of editable) {
      if (!Object.hasOwn(patch ?? {}, key) || editedAt[key] > ts) continue;
      changes[key] = patch[key];
      editedAt[key] = ts;
    }
    if (!Object.keys(changes).length) return;
    const next = state.reminders[index] = reminderFields(changes, rem, id, ts);
    next.editedAt = editedAt;
    if (!next.enabled) return { reminderId: id, type: rem.type, at: ts };
    return;
  }
  if (!validSlot(rem, slotKey)) return;
  // Out-of-order offline gestures must not undo a later explicit decision.
  if (rem.slotTimes?.[slotKey] > ts || rem.checkins?.[slotKey] > ts) return;
  if (kind === 'checkin') {
    if (action.done === false) {
      (rem.slotTimes ||= {})[slotKey] = ts;
      delete rem.checkins?.[slotKey];
      return;
    }
    markChecked(rem, slotKey, ts);
  } else {
    if (!rem.enabled || rem.editedAt?.enabled > ts || rem.checkins?.[slotKey]) return;
    if (rem.type === 'water' && (rem.lastDrinkAt >= ts || rem.snoozedAt > ts)) return;
    if (rem.type !== 'water') (rem.slotTimes ||= {})[slotKey] = ts;
    const entries = rem.type === 'water' ? {} : snoozes(rem);
    rem.snoozedAt = Math.max(rem.snoozedAt || 0, ts);
    const until = ts + range(action.minutes, 1, 120, 10) * 60_000;
    saveSnoozes(rem, { ...entries, [slotKey]: until });
  }
  return { reminderId: id, type: rem.type, slotKey, at: ts };
}

export function applyBatch(db, actions) {
  const resolved = [];
  let changed = false;
  for (const action of actions) {
    if (!validId(action?.opId)) throw Error('缺少操作标识');
    if (Object.hasOwn(db.appliedActions, action.opId)) continue;
    const event = applyAction(db, action);
    if (event) resolved.push(event);
    db.appliedActions[action.opId] = action.ts;
    changed = true;
  }
  if (changed) db.revision++;
  return { changed, resolved };
}
