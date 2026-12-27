import { createId, getLocalDateKey, mutateDb, readDb } from '../store.mjs';
import { sendExternalPush } from '../notify.mjs';

export function registerReminderRoutes(app, ctx) {
  const { broadcast, notifyDesktop, onReminderResolved } = ctx;

  app.get('/api/reminders', (_req, res) => {
    const db = readDb();
    res.json({ reminders: db.reminders, waterLogs: db.waterLogs });
  });

  app.post('/api/reminders', (req, res) => {
    const body = req.body || {};
    const type = ['med', 'water', 'bill'].includes(body.type) ? body.type : 'med';
    const title =
      String(body.title || '').trim() ||
      (type === 'med' ? '吃药提醒' : type === 'water' ? '喝水提醒' : '到期提醒');

    const newReminder = {
      id: body.id && typeof body.id === 'string' ? body.id : createId('rem'),
      type,
      title,
      note: String(body.note || '').trim(),
      enabled: body.enabled !== false,
      snoozedUntil: null,
      createdAt: Date.now(),
      ...(type === 'med'
        ? {
            times:
              Array.isArray(body.times) && body.times.length > 0
                ? [...new Set(body.times)].sort()
                : ['09:00'],
            checkins: {},
            firedKeys: {},
          }
        : type === 'water'
          ? {
              intervalMinutes: Math.min(Math.max(Number(body.intervalMinutes) || 90, 15), 480),
              startTime: body.startTime || '09:00',
              endTime: body.endTime || '22:00',
              dailyGoal: Math.min(Math.max(Number(body.dailyGoal) || 8, 1), 30),
              lastFiredAt: Date.now(),
            }
          : {
              cycle: body.cycle === 'once' ? 'once' : 'monthly',
              dayOfMonth: Math.min(Math.max(Number(body.dayOfMonth) || 1, 1), 31),
              targetDate: String(body.targetDate || ''),
              remindDaysBefore: Math.min(Math.max(Number(body.remindDaysBefore) ?? 2, 0), 30),
              time: body.time || '10:00',
              checkins: {},
              firedKeys: {},
            }),
    };

    mutateDb((db) => {
      db.reminders.push(newReminder);
    });
    broadcast('reminders:changed', { at: Date.now() });
    res.status(201).json({ reminder: newReminder });
  });

  app.put('/api/reminders/:id', (req, res) => {
    const { id } = req.params;
    const body = req.body || {};
    let updated = null;

    mutateDb((db) => {
      const idx = db.reminders.findIndex((r) => r.id === id);
      if (idx === -1) return;
      const prev = db.reminders[idx];
      const next = {
        ...prev,
        title: body.title !== undefined ? String(body.title).trim() || prev.title : prev.title,
        note: body.note !== undefined ? String(body.note).trim() : prev.note,
        enabled: body.enabled !== undefined ? Boolean(body.enabled) : prev.enabled,
      };

      if (prev.type === 'med') {
        if (Array.isArray(body.times) && body.times.length > 0) {
          next.times = [...new Set(body.times)].sort();
        }
      } else if (prev.type === 'water') {
        if (body.intervalMinutes !== undefined) {
          next.intervalMinutes = Math.min(Math.max(Number(body.intervalMinutes) || 90, 15), 480);
        }
        if (body.startTime !== undefined) next.startTime = body.startTime;
        if (body.endTime !== undefined) next.endTime = body.endTime;
        if (body.dailyGoal !== undefined) {
          next.dailyGoal = Math.min(Math.max(Number(body.dailyGoal) || 8, 1), 30);
        }
        if (body.enabled === true && prev.enabled === false) {
          next.lastFiredAt = Date.now();
        }
      } else if (prev.type === 'bill') {
        if (body.cycle === 'once' || body.cycle === 'monthly') next.cycle = body.cycle;
        if (body.dayOfMonth !== undefined) {
          next.dayOfMonth = Math.min(Math.max(Number(body.dayOfMonth) || 1, 1), 31);
        }
        if (body.targetDate !== undefined) next.targetDate = String(body.targetDate || '');
        if (body.remindDaysBefore !== undefined) {
          next.remindDaysBefore = Math.min(Math.max(Number(body.remindDaysBefore) || 0, 0), 30);
        }
        if (body.time !== undefined) next.time = body.time || '10:00';
      }

      db.reminders[idx] = next;
      updated = next;
    });

    if (!updated) return res.status(404).json({ error: '提醒不存在' });
    broadcast('reminders:changed', { at: Date.now() });
    res.json({ reminder: updated });
  });

  app.delete('/api/reminders/:id', (req, res) => {
    const { id } = req.params;
    let removed = false;
    mutateDb((db) => {
      const before = db.reminders.length;
      db.reminders = db.reminders.filter((r) => r.id !== id);
      removed = db.reminders.length < before;
    });
    if (!removed) return res.status(404).json({ error: '提醒不存在' });
    broadcast('reminders:changed', { at: Date.now() });
    res.json({ ok: true });
  });

  app.post('/api/reminders/:id/checkin', (req, res) => {
    const { id } = req.params;
    const { slotKey, done = true } = req.body || {};
    if (!slotKey) return res.status(400).json({ error: '缺少 slotKey' });

    let updated = null;
    mutateDb((db) => {
      const rem = db.reminders.find((r) => r.id === id);
      if (!rem) return;
      rem.checkins = rem.checkins || {};
      if (done) {
        rem.checkins[slotKey] = Date.now();
        rem.snoozedUntil = null;
        rem.snoozeSlotKey = null;
      } else {
        delete rem.checkins[slotKey];
      }
      updated = rem;
    });
    if (!updated) return res.status(404).json({ error: '提醒不存在' });
    broadcast('reminders:changed', { at: Date.now() });
    if (done) {
      const resolved = { reminderId: id, type: updated.type, slotKey, at: Date.now() };
      broadcast('reminder:resolved', resolved);
      onReminderResolved?.(resolved);
    }
    res.json({ reminder: updated });
  });

  app.post('/api/reminders/:id/snooze', (req, res) => {
    const { id } = req.params;
    const minutes = Math.min(Math.max(Number(req.body?.minutes) || 10, 1), 120);
    const slotKey = req.body?.slotKey || null;
    let updated = null;

    mutateDb((db) => {
      const rem = db.reminders.find((r) => r.id === id);
      if (!rem) return;
      rem.snoozedUntil = Date.now() + minutes * 60_000;
      rem.snoozeSlotKey = slotKey;
      updated = rem;
    });
    if (!updated) return res.status(404).json({ error: '提醒不存在' });
    broadcast('reminders:changed', { at: Date.now() });
    const resolved = { reminderId: id, type: updated.type, slotKey, at: Date.now() };
    broadcast('reminder:resolved', resolved);
    onReminderResolved?.(resolved);
    res.json({ reminder: updated });
  });

  app.post('/api/water/log', (req, res) => {
    const dateKey = req.body?.date || getLocalDateKey();
    const delta = Number(req.body?.delta ?? 1);
    const result = ctx.logWaterQuick(delta, dateKey);
    res.json(result);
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
