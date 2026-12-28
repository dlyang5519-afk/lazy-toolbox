import { mutateDb, readDb } from './store.mjs';
import { collectDue } from './schedule.mjs';
import { sendExternalPush, sendWindowsToast } from './notify.mjs';

export function startScheduler({ broadcast, onNativeNotify }) {
  const tick = () => {
    const { settings, reminders, waterLogs } = readDb();
    const draft = { reminders: structuredClone(reminders), waterLogs };
    const { dueEvents, changed } = collectDue(draft);
    if (!changed) return;
    mutateDb(db => {
      db.reminders = draft.reminders;
      db.revision++;
    });
    const nowMs = Date.now();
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

  const run = () => {
    try { tick(); }
    catch (err) { console.error('[scheduler]', err.message); }
  };
  // Run every 15s using local time
  const timer = setInterval(run, 15_000);
  // Defer first tick slightly after startup
  const firstTimer = setTimeout(run, 4_000);

  return () => {
    clearInterval(timer);
    clearTimeout(firstTimer);
  };
}
