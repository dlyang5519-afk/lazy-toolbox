import { getLocalDateKey, getLocalTimeHM, mutateDb, readDb } from './store.mjs';
import { sendExternalPush, sendWindowsToast } from './notify.mjs';

function hmToMinutes(hm) {
  if (!hm || typeof hm !== 'string') return 0;
  const [h, m] = hm.split(':').map((n) => parseInt(n, 10));
  if (Number.isNaN(h) || Number.isNaN(m)) return 0;
  return h * 60 + m;
}

function getNextBillDueDate(reminder, now) {
  if (reminder.cycle === 'once' && reminder.targetDate) {
    const [y, m, d] = reminder.targetDate.split('-').map(Number);
    if (!y || !m || !d) return null;
    return {
      date: new Date(y, m - 1, d, 0, 0, 0, 0),
      cycleKey: reminder.targetDate,
    };
  }

  // Monthly cycle
  const day = Math.min(Math.max(Number(reminder.dayOfMonth) || 1, 1), 31);
  const year = now.getFullYear();
  const month = now.getMonth();
  const maxDayThisMonth = new Date(year, month + 1, 0).getDate();
  const targetThisMonth = new Date(year, month, Math.min(day, maxDayThisMonth), 0, 0, 0, 0);

  const todayStart = new Date(year, month, now.getDate(), 0, 0, 0, 0);
  if (targetThisMonth >= todayStart) {
    const cycleKey = `${year}-${String(month + 1).padStart(2, '0')}`;
    return { date: targetThisMonth, cycleKey };
  }

  const nextMonthDate = new Date(year, month + 1, 1);
  const ny = nextMonthDate.getFullYear();
  const nm = nextMonthDate.getMonth();
  const maxDayNextMonth = new Date(ny, nm + 1, 0).getDate();
  return {
    date: new Date(ny, nm, Math.min(day, maxDayNextMonth), 0, 0, 0, 0),
    cycleKey: `${ny}-${String(nm + 1).padStart(2, '0')}`,
  };
}

function diffCalendarDays(targetDate, now) {
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  const startTarget = new Date(
    targetDate.getFullYear(),
    targetDate.getMonth(),
    targetDate.getDate(),
    0,
    0,
    0,
    0
  );
  return Math.round((startTarget.getTime() - startToday.getTime()) / 86_400_000);
}

export function startScheduler({ broadcast, onNativeNotify }) {
  const tick = () => {
    const now = new Date();
    const nowMs = now.getTime();
    const dateKey = getLocalDateKey(now);
    const nowMinutes = now.getHours() * 60 + now.getMinutes();
    const dueEvents = [];

    const dbSnapshot = readDb();
    const settings = dbSnapshot.settings;

    mutateDb((db) => {
      for (const rem of db.reminders) {
        if (!rem.enabled) continue;

        // Check snooze wakeup first
        if (rem.snoozedUntil && nowMs >= rem.snoozedUntil) {
          const snoozeKey = rem.snoozeSlotKey || `${dateKey}|snooze`;
          rem.snoozedUntil = null;
          rem.snoozeSlotKey = null;
          dueEvents.push({
            reminderId: rem.id,
            slotKey: snoozeKey,
            title: rem.title,
            message: rem.note ? `稍后提醒：${rem.note}` : '稍后提醒时间到了',
            type: rem.type,
            firedAt: nowMs,
          });
          continue;
        }

        if (rem.type === 'med') {
          const times = Array.isArray(rem.times) ? rem.times : [];
          rem.checkins = rem.checkins || {};
          rem.firedKeys = rem.firedKeys || {};
          for (const t of times) {
            const targetMin = hmToMinutes(t);
            const delta = nowMinutes - targetMin;
            if (delta < 0 || delta > 2) continue;

            const slotKey = `${dateKey}|${t}`;
            if (rem.checkins[slotKey] || rem.firedKeys[slotKey]) continue;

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
          const startMin = hmToMinutes(rem.startTime || '09:00');
          const endMin = hmToMinutes(rem.endTime || '22:00');
          if (nowMinutes < startMin || nowMinutes > endMin) continue;

          const intervalMs = Math.max(Number(rem.intervalMinutes) || 90, 15) * 60_000;
          const lastFired = Number(rem.lastFiredAt) || 0;
          if (lastFired === 0) {
            // Initialize baseline quietly on first start so it doesn't spam instantly
            rem.lastFiredAt = nowMs;
            continue;
          }
          if (nowMs - lastFired >= intervalMs) {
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
        } else if (rem.type === 'bill') {
          const dueInfo = getNextBillDueDate(rem, now);
          if (!dueInfo) continue;
          const daysLeft = diffCalendarDays(dueInfo.date, now);
          const before = Math.max(Number(rem.remindDaysBefore) || 0, 0);
          if (daysLeft < 0 || daysLeft > before) continue;

          rem.checkins = rem.checkins || {};
          rem.firedKeys = rem.firedKeys || {};
          if (rem.checkins[dueInfo.cycleKey]) continue;

          const targetMin = hmToMinutes(rem.time || '10:00');
          const delta = nowMinutes - targetMin;
          if (delta < 0 || delta > 2) continue;

          const fireKey = `${dateKey}|${dueInfo.cycleKey}`;
          if (rem.firedKeys[fireKey]) continue;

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
    });

    if (dueEvents.length > 0) {
      broadcast('reminders:changed', { at: nowMs });
      for (const evt of dueEvents) {
        broadcast('reminder:due', evt);
        if (settings.pcNativeToast) {
          if (typeof onNativeNotify === 'function') {
            onNativeNotify(evt.title, evt.message, evt);
          } else {
            sendWindowsToast(evt.title, evt.message);
          }
        }
        if (settings.pushUrl) {
          sendExternalPush(settings, evt.title, evt.message).catch(() => {});
        }
      }
    }
  };

  // Run every 15s using local time
  const timer = setInterval(tick, 15_000);
  // Defer first tick slightly after startup
  const firstTimer = setTimeout(tick, 4_000);

  return () => {
    clearInterval(timer);
    clearTimeout(firstTimer);
  };
}
