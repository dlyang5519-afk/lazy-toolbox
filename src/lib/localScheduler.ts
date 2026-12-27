import type { DueReminderEvent, Reminder } from '../types';
import { getTodayKey } from './format';

function hmToMinutes(hm: string): number {
  if (!hm) return 0;
  const [h, m] = hm.split(':').map((n) => parseInt(n, 10));
  if (Number.isNaN(h) || Number.isNaN(m)) return 0;
  return h * 60 + m;
}

const FIRED_CACHE_KEY = 'lazybox.localScheduler.fired.v1';

function readFiredMap(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(FIRED_CACHE_KEY) || '{}') || {};
  } catch {
    return {};
  }
}

function writeFiredMap(map: Record<string, number>) {
  try {
    // Keep map compact
    const now = Date.now();
    const pruned: Record<string, number> = {};
    for (const [k, ts] of Object.entries(map)) {
      if (now - ts < 3 * 86_400_000) pruned[k] = ts;
    }
    localStorage.setItem(FIRED_CACHE_KEY, JSON.stringify(pruned));
  } catch {
    // ignore
  }
}

/**
 * Lightweight client-side reminder scheduler used when running offline (PC is off).
 */
export function checkLocalRemindersDue(
  reminders: Reminder[],
  waterLogs: Record<string, number>,
  onDue: (evt: DueReminderEvent) => void
) {
  const now = new Date();
  const nowMs = now.getTime();
  const dateKey = getTodayKey(now);
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const fired = readFiredMap();
  let dirty = false;

  for (const rem of reminders) {
    if (!rem.enabled) continue;

    if (rem.type === 'med') {
      for (const t of rem.times || []) {
        const delta = nowMin - hmToMinutes(t);
        if (delta < 0 || delta > 2) continue;
        const slotKey = `${dateKey}|${t}`;
        const fireKey = `${rem.id}|${slotKey}`;
        if (rem.checkins?.[slotKey] || fired[fireKey]) continue;

        fired[fireKey] = nowMs;
        dirty = true;
        onDue({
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
      if (nowMin < startMin || nowMin > endMin) continue;

      const intervalMs = Math.max(Number(rem.intervalMinutes) || 90, 15) * 60_000;
      const key = `water|${rem.id}`;
      const last = fired[key] || 0;
      if (last === 0) {
        fired[key] = nowMs;
        dirty = true;
        continue;
      }
      if (nowMs - last >= intervalMs) {
        fired[key] = nowMs;
        dirty = true;
        const cups = waterLogs[dateKey] || 0;
        const goal = Number(rem.dailyGoal) || 8;
        onDue({
          reminderId: rem.id,
          slotKey: `${dateKey}|water`,
          title: rem.title || '喝口水吧',
          message: `今日已喝 ${cups} / ${goal} 杯${rem.note ? ` · ${rem.note}` : ''}`,
          type: 'water',
          firedAt: nowMs,
        });
      }
    }
  }

  if (dirty) {
    writeFiredMap(fired);
  }
}
