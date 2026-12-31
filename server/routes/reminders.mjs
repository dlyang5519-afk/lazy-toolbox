import { createId, getLocalDateKey, readDb } from '../store.mjs';
import { validId, validSlot, validDate } from '../protocol.mjs';
import { snapshot } from '../reminder-service.mjs';
import { sendExternalPush } from '../notify.mjs';

export function registerReminderRoutes(app, ctx) {
  const { broadcast, notifyDesktop, reminders: { perform, logWaterQuick } } = ctx;
  app.get('/api/reminders', (_req, res) => res.json(snapshot()));
  app.post('/api/reminders', (req, res) => {
    const id = req.body?.id || createId('rem');
    if (!validId(id)) return res.status(400).json({ error: '无效 ID' });
    if (readDb().deletedReminders[id]) return res.status(409).json({ error: '提醒已删除' });
    res.status(201).json({ reminder: perform('create', id, { patch: req.body }) });
  });

  function edit(kind) {
    return (req, res) => {
      const { id } = req.params;
      const rem = readDb().reminders.find(r => r.id === id);
      if (!rem) return res.status(404).json({ error: '提醒不存在' });
      const { slotKey, minutes, done, opId } = req.body || {};
      if (['checkin', 'snooze'].includes(kind) && !validSlot(rem, slotKey)) {
        return res.status(400).json({ error: '无效 slotKey' });
      }
      const reminder = perform(kind, id, { slotKey, minutes, done, opId: validId(opId) ? opId : undefined, patch: req.body });
      res.json(kind === 'delete' ? { ok: true } : { reminder });
    };
  }
  app.put('/api/reminders/:id', edit('update'));
  app.delete('/api/reminders/:id', edit('delete'));
  app.post('/api/reminders/:id/checkin', edit('checkin'));
  app.post('/api/reminders/:id/snooze', edit('snooze'));

  app.post('/api/water/log', (req, res) => {
    const { date = getLocalDateKey(), delta = 1, opId } = req.body || {};
    if (!validDate(date) || !Number.isSafeInteger(delta) || Math.abs(delta) > 100 || (opId && !validId(opId))) {
      return res.status(400).json({ error: '无效饮水记录' });
    }
    res.json(logWaterQuick(delta, date, opId));
  });

  app.post('/api/reminders/test-notify', async (req, res) => {
    const db = readDb();
    const rawType = req.body?.type;
    const type = rawType === 'med' || rawType === 'bill' ? rawType : 'water';
    const title =
      type === 'med'
        ? '该吃药了 · 测试提醒'
        : type === 'bill'
          ? '到期提醒 · 测试提醒'
          : '喝口水吧 · 测试提醒';
    const message = '直接点下方按钮即可打卡，不用打开主窗口。';
    const evt = {
      reminderId: 'test',
      slotKey: `${getLocalDateKey()}|test`,
      title,
      message,
      type,
      firedAt: Date.now(),
      isTest: true,
    };
    broadcast('reminder:due', evt);

    if (db.settings.pcNativeToast) {
      notifyDesktop(evt.title, evt.message, evt);
    }
    const pushResult = db.settings.pushUrl
      ? await sendExternalPush(db.settings, evt.title, evt.message)
      : { skipped: true };

    res.json({ ok: true, pcNativeToast: db.settings.pcNativeToast, pushResult });
  });
}
