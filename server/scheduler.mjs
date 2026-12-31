import { mutateDb, readDb, onRemindersChanged } from './store.mjs';
import { collectDue } from './schedule.mjs';
import { sendExternalPush, sendWindowsToast } from './notify.mjs';

export function startScheduler({ broadcast, onNativeNotify = sendWindowsToast }) {
  let timer, stopped = false, queued = false;
  function schedule(delay) {
    clearTimeout(timer);
    queued = delay <= 0;
    if (!stopped && Number.isFinite(delay)) timer = setTimeout(run, Math.max(0, delay));
  }

  function run() {
    if (stopped) return;
    queued = true; // Our own synchronous commit must not schedule a second scan.
    try {
      const { settings, reminders, waterLogs } = readDb();
      const draft = { reminders: structuredClone(reminders), waterLogs };
      const { dueEvents, nextAt, changed } = collectDue(draft);
      if (changed) {
        mutateDb(db => {
          db.reminders = draft.reminders;
          db.revision++;
        }, []);
      }
      schedule(nextAt - Date.now());
      if (!dueEvents.length) return;
      broadcast('reminders:changed', { at: Date.now() });
      for (const evt of dueEvents) {
        broadcast('reminder:due', evt);
        if (settings.pcNativeToast) {
          try { onNativeNotify(evt.title, evt.message, evt); }
          catch (err) { console.warn('[scheduler] notification:', err.message); }
        }
        if (settings.pushUrl) sendExternalPush(settings, evt.title, evt.message).catch(() => {});
      }
    } catch (err) {
      console.error('[scheduler]', err.message);
      schedule(15000);
    }
  }

  const unsubscribe = onRemindersChanged(() => { if (!queued) schedule(0); });
  schedule(4000);
  return Object.assign(() => {
    stopped = true;
    unsubscribe();
    clearTimeout(timer);
  }, { wake: run });
}
