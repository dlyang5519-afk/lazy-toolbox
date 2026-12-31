import { saveSnoozes, validDate, snoozes } from './protocol.mjs';

export function getLocalDateKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getLocalTimeHM(date = new Date()) {
  const h = String(date.getHours()).padStart(2, '0');
  const m = String(date.getMinutes()).padStart(2, '0');
  return `${h}:${m}`;
}

function hmToMinutes(hm) {
  if (!hm || typeof hm !== 'string') return 0;
  const [h, m] = hm.split(':').map((n) => parseInt(n, 10));
  if (Number.isNaN(h) || Number.isNaN(m)) return 0;
  return h * 60 + m;
}

export function getBillDueSummary(rem, now = new Date()) {
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  if (rem.cycle === 'once') {
    if (!validDate(rem.targetDate)) return null;
    const [y, m, d] = rem.targetDate.split('-').map(Number);
    if (!y || !m || !d) return null;
    const due = new Date(y, m - 1, d);
    const daysLeft = Math.round((due.getTime() - todayStart.getTime()) / 86_400_000);
    return {
      cycleKey: rem.targetDate,
      dueLabel: `${m}月${d}日`,
      daysLeft,
    };
  }

  const day = Math.min(Math.max(Number(rem.dayOfMonth) || 1, 1), 31);
  const year = now.getFullYear();
  const month = now.getMonth();
  const maxDayThis = new Date(year, month + 1, 0).getDate();
  let due = new Date(year, month, Math.min(day, maxDayThis));
  let cycleKey = `${year}-${String(month + 1).padStart(2, '0')}`;

  if (due < todayStart) {
    const next = new Date(year, month + 1, 1);
    const maxDayNext = new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate();
    due = new Date(next.getFullYear(), next.getMonth(), Math.min(day, maxDayNext));
    cycleKey = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}`;
  }

  const daysLeft = Math.round((due.getTime() - todayStart.getTime()) / 86_400_000);
  return {
    cycleKey,
    dueLabel: `${due.getMonth() + 1}月${due.getDate()}日`,
    daysLeft,
  };
}

// Catch up unhandled slots from the current local calendar day, once per slot.
export function collectDue(db, now = new Date()) {
  const nowMs = now.getTime();
  const dateKey = getLocalDateKey(now);
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const dueEvents = [];

  let nextAt = Infinity;
  const midnight = +new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  function atMinute(minutes) {
    const wall = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, minutes);
    // Date picks the first occurrence in a repeated hour. During the second
    // one this can put a future wall minute in the past, spinning the timer.
    const offset = now.getTimezoneOffset() - wall.getTimezoneOffset();
    if (offset > 0) {
      const second = +wall + offset * 60_000;
      if (new Date(second).getTimezoneOffset() === now.getTimezoneOffset()) return second;
    }
    return +wall;
  }
  function due(rem, minutes) {
    if (minutes > nowMinutes) {
      nextAt = Math.min(nextAt, atMinute(minutes));
      return false;
    }
    return !(rem.createdAt >= atMinute(minutes) + 60_000);
  }
  let changed = false;
  for (const rem of db.reminders) {
    if (!rem.enabled) continue;
    // Re-evaluate calendar keys at the next local midnight (including DST days).
    nextAt = Math.min(nextAt, midnight);

    const slots = snoozes(rem);
    let expired = false;
    for (const [slotKey, until] of Object.entries(slots)) {
      if (nowMs < until) {
        nextAt = Math.min(nextAt, until);
        continue;
      }
      delete slots[slotKey];
      expired = changed = true;
      if (slotKey && !rem.checkins?.[slotKey]) {
        if (rem.type === 'water') rem.lastFiredAt = nowMs;
        else {
          rem.firedKeys ||= {};
          rem.firedKeys[rem.type === 'bill' ? dateKey + '|' + slotKey : slotKey] = nowMs;
        }
        dueEvents.push({
          reminderId: rem.id, slotKey, title: rem.title,
          message: rem.note ? '稍后提醒：' + rem.note : '稍后提醒时间到了',
          type: rem.type, firedAt: nowMs, snoozedUntil: until,
        });
      }
    }
    if (expired) saveSnoozes(rem, slots);

    if (rem.type === 'med') {
      const times = Array.isArray(rem.times) ? rem.times : [];
      rem.checkins = rem.checkins || {};
      rem.firedKeys = rem.firedKeys || {};
      for (const t of times) {
        const slotKey = `${dateKey}|${t}`;
        if (slots[slotKey] || rem.checkins[slotKey] || rem.firedKeys[slotKey] || !due(rem, hmToMinutes(t))) continue;

        rem.firedKeys[slotKey] = nowMs;
        dueEvents.push({
          reminderId: rem.id,
          slotKey,
          title: `该吃药了 · ${rem.title}`,
          message: `${t}${rem.note ? ` · ${rem.note}` : ''}`,
          type: 'med',
          firedAt: nowMs,
        });
      }
    } else if (rem.type === 'water') {
      if (rem.snoozedUntil) continue;
      const startMin = hmToMinutes(rem.startTime || '09:00');
      const endMin = hmToMinutes(rem.endTime || '22:00');
      const open = startMin <= endMin ? nowMinutes >= startMin && nowMinutes <= endMin
        : nowMinutes >= startMin || nowMinutes <= endMin;
      if (!open) {
        if (nowMinutes < startMin) nextAt = Math.min(nextAt, atMinute(startMin));
        continue;
      }

      const intervalMs = Math.max(Number(rem.intervalMinutes) || 90, 15) * 60_000;
      const lastFired = Number(rem.lastFiredAt) || 0;
      if (lastFired === 0) {
        // Initialize baseline quietly on first start so it doesn't spam instantly
        rem.lastFiredAt = nowMs;
        changed = true;
      } else if (nowMs - lastFired >= intervalMs) {
        rem.lastFiredAt = nowMs;
        const cups = db.waterLogs?.[dateKey] || 0;
        const goal = Number(rem.dailyGoal) || 8;
        dueEvents.push({
          reminderId: rem.id,
          slotKey: `${dateKey}|${getLocalTimeHM(now)}`,
          title: rem.title || '喝口水吧',
          message: `今日已喝 ${cups} / ${goal} 杯${rem.note ? ` · ${rem.note}` : ''}`,
          type: 'water',
          firedAt: nowMs,
        });
      }
      const nextWater = Number(rem.lastFiredAt) + intervalMs;
      if (endMin < nowMinutes || nextWater < atMinute(endMin + 1)) nextAt = Math.min(nextAt, nextWater);
    } else if (rem.type === 'bill') {
      const dueInfo = getBillDueSummary(rem, now);
      if (!dueInfo) continue;
      const daysLeft = dueInfo.daysLeft;
      const before = Math.max(Number(rem.remindDaysBefore) || 0, 0);
      if (daysLeft < 0 || daysLeft > before) continue;

      rem.checkins = rem.checkins || {};
      rem.firedKeys = rem.firedKeys || {};
      const fireKey = `${dateKey}|${dueInfo.cycleKey}`;
      if (slots[dueInfo.cycleKey] || rem.checkins[dueInfo.cycleKey] || rem.firedKeys[fireKey] ||
          !due(rem, hmToMinutes(rem.time || '10:00'))) continue;

      rem.firedKeys[fireKey] = nowMs;
      const dayLabel = daysLeft === 0 ? '今天到期' : `还有 ${daysLeft} 天到期`;
      dueEvents.push({
        reminderId: rem.id,
        slotKey: dueInfo.cycleKey,
        title: `${rem.title}（${dayLabel}）`,
        message: rem.note || '记得及时处理或取消自动续费',
        type: 'bill',
        firedAt: nowMs,
      });
    }
  }

  return { dueEvents, nextAt, changed: changed || dueEvents.length > 0 };
}
