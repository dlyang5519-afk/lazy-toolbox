import { applyAction } from '../../server/protocol.mjs';
import { collectDue } from '../../server/schedule.mjs';
import type { Reminder, DueReminderEvent } from '../types';
import { createLocalId, isOfflineDirty, setOfflineDirty } from './offlineStore.ts';
import { androidBridge } from './androidBridge.ts';

export interface ReminderState {
  reminders: Reminder[];
  waterLogs: Record<string, number>;
  revision?: number;
}
export interface Gesture {
  kind: 'create' | 'update' | 'delete' | 'water' | 'checkin' | 'snooze';
  reminderId?: string;
  slotKey?: string;
  minutes?: number;
  done?: boolean;
  patch?: Partial<Reminder>;
  dateKey?: string;
  delta?: number;
}
export type Action = Gesture & { ts: number; opId: string };
export interface Journal extends ReminderState {
  pending: Action[];
  legacy?: ReminderState;
  nativeIds: string[];
}
const KEY = 'lazybox.reminder.journal.v2';

export function openJournal({ reminders, waterLogs }: ReminderState): Journal {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.reminders) && parsed.waterLogs && Array.isArray(parsed.pending) &&
          Array.isArray(parsed.nativeIds)) return parsed;
    }
  } catch { /* use the last snapshot */ }
  return { reminders, waterLogs, pending: [], nativeIds: [],
    legacy: isOfflineDirty() ? { reminders, waterLogs } : undefined };
}

export function persist(journal: Journal) {
  // The projection and unapplied operation list must survive a restart together.
  const data = JSON.stringify(journal);
  try { localStorage.setItem(KEY, data); }
  catch {
    // Recover quota from the replaceable clipboard/software cache first.
    localStorage.removeItem('lazybox.offline.state.v1');
    localStorage.setItem(KEY, data);
  }
  setOfflineDirty(false);
}

export function append(journal: Journal, gesture: Gesture, native?: Action): Journal {
  const op = native || { ...gesture, opId: globalThis.crypto?.randomUUID?.() || createLocalId('op'), ts: Date.now() };
  if (journal.pending.some(item => item.opId === op.opId) || journal.nativeIds.includes(op.opId)) return journal;
  const next = { ...journal, reminders: structuredClone(journal.reminders), waterLogs: { ...journal.waterLogs },
    pending: [...journal.pending, op] };
  applyAction(next, op);
  if (native) next.nativeIds = [...next.nativeIds, op.opId];
  return next;
}

export function reconcile(current: Journal, remote: ReminderState, acknowledged: string[]): Journal {
  const accepted = new Set(acknowledged);
  const pending = current.pending.filter(op => !accepted.has(op.opId));
  if (current.revision !== undefined && remote.revision !== undefined && remote.revision < current.revision) {
    return { ...current, pending };
  }
  const { reminders, waterLogs, revision } = remote;
  const next = { reminders, waterLogs, revision, pending, nativeIds: current.nativeIds };
  // Gestures captured while the request was in flight still belong on top.
  for (const op of pending) applyAction(next, op);
  return next;
}

export function pruneNativeIds(journal: Journal): Journal {
  const pendingIds = new Set(journal.pending.map(op => op.opId));
  const kept: string[] = [];
  const seen = new Set<string>();
  const tail = journal.nativeIds.slice(-64);
  for (const id of journal.nativeIds) {
    if (pendingIds.has(id) && !seen.has(id)) {
      kept.push(id);
      seen.add(id);
    }
  }
  for (const id of tail) {
    if (!seen.has(id)) {
      kept.push(id);
      seen.add(id);
    }
  }
  if (kept.length === journal.nativeIds.length && kept.every((id, i) => id === journal.nativeIds[i])) {
    return journal;
  }
  return { ...journal, nativeIds: kept };
}

export function checkLocal(journal: Journal) {
  const draft = { ...journal, reminders: structuredClone(journal.reminders) };
  const result = collectDue(draft);
  return { next: result.changed ? draft : journal, events: result.dueEvents as DueReminderEvent[] };
}

export async function publishNative(journal: Journal): Promise<boolean> {
  if (!androidBridge.isAvailable()) return true;
  const { reminders, waterLogs, revision, nativeIds, pending } = journal;
  const res = await androidBridge.syncReminders(reminders, waterLogs, nativeIds, journal.legacy ? [] : pending, revision || 0);
  return res?.installed !== false;
}
