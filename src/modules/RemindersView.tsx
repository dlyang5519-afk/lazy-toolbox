import { useMemo, useState } from 'react';
import {
  Bell,
  CalendarClock,
  Check,
  ChevronDown,
  ChevronUp,
  Droplets,
  Minus,
  Pencil,
  Pill,
  Plus,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import type { Reminder } from '../types';
import { formatHM, getTodayKey } from '../lib/format';
import { InfoTip } from '../components/InfoTip';

interface RemindersViewProps {
  reminders: Reminder[];
  waterLogs: Record<string, number>;
  onCheckin: (id: string, slotKey: string, done: boolean) => Promise<void>;
  onLogWater: (delta: number) => Promise<void>;
  onCreate: (payload: Partial<Reminder>) => Promise<void>;
  onUpdate: (id: string, payload: Partial<Reminder>) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onQuickSendClip: (text: string) => Promise<void>;
  onOpenClipboard: () => void;
  onTestNotify: () => Promise<void>;
}

function getBillDueSummary(rem: Reminder) {
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  if (rem.cycle === 'once' && rem.targetDate) {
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

interface ReminderFormModalProps {
  initial: Reminder | null;
  onSave: (payload: Partial<Reminder>, editId?: string) => Promise<void>;
  onClose: () => void;
}

function ReminderFormModal({ initial, onSave, onClose }: ReminderFormModalProps) {
  const [type, setType] = useState<'med' | 'water' | 'bill'>(initial?.type || 'med');
  const [title, setTitle] = useState(initial?.title || '');
  const [note, setNote] = useState(initial?.note || '');
  const [times, setTimes] = useState<string[]>(initial?.times?.length ? initial.times : ['09:00', '21:00']);
  const [newTime, setNewTime] = useState('12:30');
  const [intervalMinutes, setIntervalMinutes] = useState(initial?.intervalMinutes || 90);
  const [startTime, setStartTime] = useState(initial?.startTime || '09:30');
  const [endTime, setEndTime] = useState(initial?.endTime || '22:00');
  const [dailyGoal, setDailyGoal] = useState(initial?.dailyGoal || 8);
  const [cycle, setCycle] = useState<'monthly' | 'once'>(initial?.cycle || 'monthly');
  const [dayOfMonth, setDayOfMonth] = useState(initial?.dayOfMonth || 28);
  const [targetDate, setTargetDate] = useState(initial?.targetDate || getTodayKey());
  const [remindDaysBefore, setRemindDaysBefore] = useState(initial?.remindDaysBefore ?? 2);
  const [billTime, setBillTime] = useState(initial?.time || '10:00');
  const [saving, setSaving] = useState(false);

  const addTimeSlot = () => {
    if (!newTime) return;
    if (!times.includes(newTime)) {
      setTimes([...times, newTime].sort());
    }
  };

  const removeTimeSlot = (t: string) => {
    if (times.length <= 1) return;
    setTimes(times.filter((x) => x !== t));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payload: Partial<Reminder> = {
        type,
        title: title.trim() || (type === 'med' ? '吃药提醒' : type === 'water' ? '喝水提醒' : '续费提醒'),
        note: note.trim(),
        enabled: initial ? initial.enabled : true,
      };
      if (type === 'med') {
        payload.times = times;
      } else if (type === 'water') {
        payload.intervalMinutes = intervalMinutes;
        payload.startTime = startTime;
        payload.endTime = endTime;
        payload.dailyGoal = dailyGoal;
      } else {
        payload.cycle = cycle;
        payload.dayOfMonth = dayOfMonth;
        payload.targetDate = targetDate;
        payload.remindDaysBefore = remindDaysBefore;
        payload.time = billTime;
      }
      await onSave(payload, initial?.id);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/35 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <form
        onSubmit={handleSubmit}
        role="dialog"
        aria-modal="true"
        aria-label={initial ? '编辑提醒' : '新建提醒'}
        className="w-full max-w-[440px] fluent-card p-5 animate-soft-in max-h-[90vh] overflow-y-auto"
        style={{ boxShadow: 'var(--shadow-modal)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-[16px] font-semibold" style={{ color: 'var(--text-primary)' }}>
            {initial ? '编辑提醒' : '新建提醒'}
          </h3>
          <button type="button" onClick={onClose} className="fluent-btn fluent-btn-ghost w-8 h-8" aria-label="关闭">
            <X size={16} />
          </button>
        </div>

        {!initial && (
          <div
            className="grid grid-cols-3 gap-1 p-1 rounded-xl mb-4"
            style={{ backgroundColor: 'var(--bg-subtle)' }}
          >
            {(
              [
                { id: 'med', label: '吃药', icon: Pill },
                { id: 'water', label: '喝水', icon: Droplets },
                { id: 'bill', label: '续费到期', icon: CalendarClock },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const active = type === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setType(tab.id)}
                  className="h-9 rounded-lg text-[13px] font-medium flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                  style={{
                    backgroundColor: active ? 'var(--bg-surface)' : 'transparent',
                    color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                    boxShadow: active ? 'var(--shadow-card)' : 'none',
                  }}
                >
                  <Icon size={14} />
                  {tab.label}
                </button>
              );
            })}
          </div>
        )}

        <div className="space-y-3.5">
          <div>
            <label className="block text-[12.5px] font-medium mb-1" style={{ color: 'var(--text-secondary)' }}>
              名称
            </label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={type === 'med' ? '例如：降压药 / 维生素' : type === 'water' ? '喝水提醒' : '例如：视频会员续费'}
              className="fluent-input w-full h-10 px-3 text-[13.5px]"
              autoFocus
            />
          </div>

          {type === 'med' && (
            <div>
              <label className="block text-[12.5px] font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                每天提醒时间
              </label>
              <div className="flex flex-wrap gap-2 mb-2">
                {times.map((t) => (
                  <span
                    key={t}
                    className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-[13px] font-medium tabular-nums border"
                    style={{
                      backgroundColor: 'var(--accent-soft)',
                      borderColor: 'transparent',
                      color: 'var(--accent)',
                    }}
                  >
                    {t}
                    {times.length > 1 && (
                      <button
                        type="button"
                        onClick={() => removeTimeSlot(t)}
                        className="cursor-pointer opacity-70 hover:opacity-100"
                        aria-label={`移除 ${t}`}
                      >
                        <X size={13} />
                      </button>
                    )}
                  </span>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="time"
                  value={newTime}
                  onChange={(e) => setNewTime(e.target.value)}
                  className="fluent-input h-9 px-2.5 text-[13px] tabular-nums flex-1"
                />
                <button
                  type="button"
                  onClick={addTimeSlot}
                  className="fluent-btn fluent-btn-secondary h-9 px-3 text-[13px]"
                >
                  <Plus size={14} />
                  加个时间点
                </button>
              </div>
            </div>
          )}

          {type === 'water' && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[12.5px] font-medium mb-1" style={{ color: 'var(--text-secondary)' }}>
                  间隔（分钟）
                </label>
                <input
                  type="number"
                  min={15}
                  max={480}
                  step={15}
                  value={intervalMinutes}
                  onChange={(e) => setIntervalMinutes(Number(e.target.value))}
                  className="fluent-input w-full h-9 px-3 text-[13px] tabular-nums"
                />
              </div>
              <div>
                <label className="block text-[12.5px] font-medium mb-1" style={{ color: 'var(--text-secondary)' }}>
                  每日目标（杯）
                </label>
                <input
                  type="number"
                  min={1}
                  max={30}
                  value={dailyGoal}
                  onChange={(e) => setDailyGoal(Number(e.target.value))}
                  className="fluent-input w-full h-9 px-3 text-[13px] tabular-nums"
                />
              </div>
              <div>
                <label className="block text-[12.5px] font-medium mb-1" style={{ color: 'var(--text-secondary)' }}>
                  开始时段
                </label>
                <input
                  type="time"
                  value={startTime}
                  onChange={(e) => setStartTime(e.target.value)}
                  className="fluent-input w-full h-9 px-2.5 text-[13px] tabular-nums"
                />
              </div>
              <div>
                <label className="block text-[12.5px] font-medium mb-1" style={{ color: 'var(--text-secondary)' }}>
                  结束（免打扰）
                </label>
                <input
                  type="time"
                  value={endTime}
                  onChange={(e) => setEndTime(e.target.value)}
                  className="fluent-input w-full h-9 px-2.5 text-[13px] tabular-nums"
                />
              </div>
            </div>
          )}

          {type === 'bill' && (
            <div className="space-y-3">
              <div className="flex gap-2">
                {(
                  [
                    { id: 'monthly', label: '每月固定日' },
                    { id: 'once', label: '指定日期' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setCycle(opt.id)}
                    className="h-9 px-3 rounded-lg text-[13px] cursor-pointer border transition-colors"
                    style={{
                      backgroundColor: cycle === opt.id ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                      borderColor: cycle === opt.id ? 'var(--accent)' : 'var(--border-hairline)',
                      color: cycle === opt.id ? 'var(--accent)' : 'var(--text-secondary)',
                    }}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-3">
                {cycle === 'monthly' ? (
                  <div>
                    <label className="block text-[12.5px] font-medium mb-1" style={{ color: 'var(--text-secondary)' }}>
                      每月几号
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={31}
                      value={dayOfMonth}
                      onChange={(e) => setDayOfMonth(Number(e.target.value))}
                      className="fluent-input w-full h-9 px-3 text-[13px] tabular-nums"
                    />
                  </div>
                ) : (
                  <div>
                    <label className="block text-[12.5px] font-medium mb-1" style={{ color: 'var(--text-secondary)' }}>
                      到期日期
                    </label>
                    <input
                      type="date"
                      value={targetDate}
                      onChange={(e) => setTargetDate(e.target.value)}
                      className="fluent-input w-full h-9 px-2.5 text-[13px] tabular-nums"
                    />
                  </div>
                )}
                <div>
                  <label className="block text-[12.5px] font-medium mb-1" style={{ color: 'var(--text-secondary)' }}>
                    提前几天提醒
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={30}
                    value={remindDaysBefore}
                    onChange={(e) => setRemindDaysBefore(Number(e.target.value))}
                    className="fluent-input w-full h-9 px-3 text-[13px] tabular-nums"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[12.5px] font-medium mb-1" style={{ color: 'var(--text-secondary)' }}>
                  提醒时间
                </label>
                <input
                  type="time"
                  value={billTime}
                  onChange={(e) => setBillTime(e.target.value)}
                  className="fluent-input w-full h-9 px-2.5 text-[13px] tabular-nums"
                />
              </div>
            </div>
          )}

          <div>
            <label className="block text-[12.5px] font-medium mb-1" style={{ color: 'var(--text-secondary)' }}>
              备注（可选）
            </label>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="比如：饭后吃、去微信取消自动续费"
              className="fluent-input w-full h-9 px-3 text-[13px]"
            />
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 mt-5 pt-4 border-t" style={{ borderColor: 'var(--border-hairline)' }}>
          <button type="button" onClick={onClose} className="fluent-btn fluent-btn-ghost h-9 px-4 text-[13px]">
            取消
          </button>
          <button type="submit" disabled={saving} className="fluent-btn fluent-btn-primary h-9 px-4 text-[13px]">
            <Check size={15} />
            {saving ? '保存中…' : '保存'}
          </button>
        </div>
      </form>
    </div>
  );
}

export function RemindersView({
  reminders,
  waterLogs,
  onCheckin,
  onLogWater,
  onCreate,
  onUpdate,
  onDelete,
  onQuickSendClip,
  onOpenClipboard,
  onTestNotify,
}: RemindersViewProps) {
  const [quickText, setQuickText] = useState('');
  const [sendingQuick, setSendingQuick] = useState(false);
  const [showRules, setShowRules] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Reminder | null>(null);

  const todayKey = getTodayKey();
  const cupsToday = waterLogs[todayKey] || 0;

  const medReminders = useMemo(() => reminders.filter((r) => r.type === 'med' && r.enabled), [reminders]);
  const waterReminder = useMemo(() => reminders.find((r) => r.type === 'water' && r.enabled), [reminders]);
  const billReminders = useMemo(() => reminders.filter((r) => r.type === 'bill' && r.enabled), [reminders]);

  const todayMedSlots = useMemo(() => {
    const slots: Array<{ rem: Reminder; time: string; slotKey: string; doneAt?: number }> = [];
    for (const rem of medReminders) {
      for (const time of rem.times || []) {
        const slotKey = `${todayKey}|${time}`;
        slots.push({
          rem,
          time,
          slotKey,
          doneAt: rem.checkins?.[slotKey],
        });
      }
    }
    return slots.sort((a, b) => a.time.localeCompare(b.time));
  }, [medReminders, todayKey]);

  const handleQuickSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const val = quickText.trim();
    if (!val) return;
    setSendingQuick(true);
    try {
      await onQuickSendClip(val);
      setQuickText('');
    } finally {
      setSendingQuick(false);
    }
  };

  const handleSaveModal = async (payload: Partial<Reminder>, editId?: string) => {
    if (editId) {
      await onUpdate(editId, payload);
    } else {
      await onCreate(payload);
    }
  };

  const waterGoal = Number(waterReminder?.dailyGoal) || 8;
  const waterPct = Math.min(100, Math.round((cupsToday / Math.max(waterGoal, 1)) * 100));

  const todayFormatted = (() => {
    const d = new Date();
    const week = ['日', '一', '二', '三', '四', '五', '六'][d.getDay()];
    return `${d.getMonth() + 1}月${d.getDate()}日 · 周${week}`;
  })();

  return (
    <div className="space-y-5">
      {/* Compact Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[22px] font-semibold tracking-tight" style={{ color: 'var(--text-primary)' }}>
            今日提醒
          </h1>
          <p className="text-[13px] mt-0.5 tabular-nums" style={{ color: 'var(--text-muted)' }}>
            {todayFormatted}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onTestNotify}
            className="fluent-btn fluent-btn-secondary h-9 px-3 text-[13px]"
          >
            <Bell size={14} />
            试响一下
          </button>
          <button
            type="button"
            onClick={() => {
              setEditing(null);
              setModalOpen(true);
            }}
            className="fluent-btn fluent-btn-primary h-9 px-3.5 text-[13px]"
          >
            <Plus size={15} />
            新建
          </button>
        </div>
      </div>

      {/* Zero-friction quick paste bar right on home */}
      <form
        onSubmit={handleQuickSend}
        className="fluent-card p-2 flex items-center gap-2"
      >
        <input
          type="text"
          value={quickText}
          onChange={(e) => setQuickText(e.target.value)}
          placeholder="随手发一条文字或链接…"
          className="flex-1 min-w-0 h-10 px-3 bg-transparent border-0 text-[13.5px] focus:outline-none"
          style={{ color: 'var(--text-primary)' }}
        />
        {quickText.trim() ? (
          <button
            type="submit"
            disabled={sendingQuick}
            className="fluent-btn fluent-btn-primary h-9 px-3.5 text-[13px] shrink-0"
          >
            <Send size={14} />
            发过去
          </button>
        ) : (
          <button
            type="button"
            onClick={onOpenClipboard}
            className="fluent-btn fluent-btn-ghost h-9 px-3 text-[12.5px] shrink-0"
          >
            看中转站
          </button>
        )}
      </form>

      {/* Meds Check-in Cards (big tactile 1-tap buttons) */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between px-0.5">
          <h2 className="text-[13px] font-semibold flex items-center gap-1.5" style={{ color: 'var(--text-secondary)' }}>
            <Pill size={14} style={{ color: 'var(--accent)' }} />
            <span>吃药打卡</span>
            <InfoTip text="点一下确认已服，防止忘记或重复吃药" />
          </h2>
          {todayMedSlots.length > 0 && (
            <span className="text-[12px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
              已完成 {todayMedSlots.filter((s) => s.doneAt).length} / {todayMedSlots.length}
            </span>
          )}
        </div>

        {todayMedSlots.length === 0 ? (
          <div className="fluent-card p-5 text-[13px] flex items-center justify-between gap-3" style={{ color: 'var(--text-muted)' }}>
            <span>还没有开启吃药提醒</span>
            <button
              type="button"
              onClick={() => {
                setEditing(null);
                setModalOpen(true);
              }}
              className="fluent-btn fluent-btn-secondary h-8 px-3 text-[12.5px]"
            >
              添加
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {todayMedSlots.map(({ rem, time, slotKey, doneAt }) => {
              const isDone = Boolean(doneAt);
              return (
                <button
                  key={`${rem.id}_${slotKey}`}
                  type="button"
                  onClick={() => onCheckin(rem.id, slotKey, !isDone)}
                  className="fluent-card p-4 text-left flex items-center gap-4 cursor-pointer transition-transform hover:border-[var(--border-strong)] active:scale-[0.99] min-h-[76px]"
                  style={{
                    backgroundColor: isDone
                      ? 'color-mix(in srgb, var(--success) 7%, var(--bg-surface))'
                      : 'var(--bg-surface)',
                    borderColor: isDone ? 'var(--success-soft)' : undefined,
                  }}
                >
                  <div
                    className="w-12 h-12 rounded-xl shrink-0 flex items-center justify-center transition-colors"
                    style={{
                      backgroundColor: isDone ? 'var(--success-soft)' : 'var(--accent-soft)',
                      color: isDone ? 'var(--success)' : 'var(--accent)',
                    }}
                  >
                    {isDone ? <Check size={22} strokeWidth={2.5} /> : <Pill size={20} />}
                  </div>

                  <div className="flex-1 min-w-0">
                    <div className="flex items-baseline gap-2">
                      <span
                        className="text-[19px] font-semibold tabular-nums leading-none"
                        style={{ color: isDone ? 'var(--text-muted)' : 'var(--text-primary)' }}
                      >
                        {time}
                      </span>
                      <span
                        className="text-[13.5px] font-medium truncate"
                        style={{
                          color: isDone ? 'var(--text-muted)' : 'var(--text-secondary)',
                          textDecoration: isDone ? 'line-through' : 'none',
                        }}
                      >
                        {rem.title}
                      </span>
                    </div>
                    <div className="text-[12px] mt-1.5 truncate" style={{ color: isDone ? 'var(--success)' : 'var(--text-muted)' }}>
                      {isDone ? `已服 · ${formatHM(doneAt!)}（再点可撤销）` : rem.note || '轻点一下打卡确认'}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Water & Upcoming Bills row */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
        {/* Water card */}
        <section className="fluent-card p-4 flex flex-col justify-between gap-4">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div
                className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
                style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
              >
                <Droplets size={19} />
              </div>
              <div>
                <div className="text-[14.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                  今日喝水
                </div>
                <div className="text-[12px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                  {waterReminder
                    ? `每 ${waterReminder.intervalMinutes || 90} 分钟 · ${waterReminder.startTime}–${waterReminder.endTime}`
                    : '未开启定时'}
                </div>
              </div>
            </div>
            <div className="text-right shrink-0">
              <span className="text-[22px] font-semibold tabular-nums" style={{ color: 'var(--text-primary)' }}>
                {cupsToday}
              </span>
              <span className="text-[13px] tabular-nums ml-1" style={{ color: 'var(--text-muted)' }}>
                / {waterGoal} 杯
              </span>
            </div>
          </div>

          <div
            className="h-2 rounded-full overflow-hidden"
            style={{ backgroundColor: 'var(--bg-subtle)' }}
          >
            <div
              className="h-full rounded-full transition-all duration-300"
              style={{
                width: `${waterPct}%`,
                backgroundColor: waterPct >= 100 ? 'var(--success)' : 'var(--accent)',
              }}
            />
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onLogWater(1)}
              className="fluent-btn fluent-btn-primary h-10 flex-1 text-[13.5px]"
            >
              <Plus size={16} />
              喝了 1 杯
            </button>
            <button
              type="button"
              onClick={() => onLogWater(-1)}
              disabled={cupsToday <= 0}
              className="fluent-btn fluent-btn-secondary h-10 w-10"
              aria-label="减一杯"
              title="撤回一杯"
            >
              <Minus size={15} />
            </button>
          </div>
        </section>

        {/* Bills & renewals card */}
        <section className="fluent-card p-4 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div
                className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
                style={{ backgroundColor: 'var(--warn-soft)', color: 'var(--warn)' }}
              >
                <CalendarClock size={18} />
              </div>
              <div>
                <div className="text-[14.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                  续费与到期
                </div>
              </div>
            </div>
          </div>

          {billReminders.length === 0 ? (
            <div
              className="flex-1 rounded-xl p-3.5 text-[12.5px] flex items-center justify-between gap-2"
              style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-muted)' }}
            >
              <span>暂无启用的到期提醒</span>
              <button
                type="button"
                onClick={() => {
                  setEditing(null);
                  setModalOpen(true);
                }}
                className="font-medium cursor-pointer hover:underline"
                style={{ color: 'var(--accent)' }}
              >
                加一个
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              {billReminders.map((rem) => {
                const info = getBillDueSummary(rem);
                if (!info) return null;
                const isDone = Boolean(rem.checkins?.[info.cycleKey]);
                const urgent = !isDone && info.daysLeft <= (rem.remindDaysBefore ?? 2);
                return (
                  <div
                    key={rem.id}
                    className="rounded-xl px-3 py-2.5 flex items-center justify-between gap-3"
                    style={{ backgroundColor: 'var(--bg-subtle)' }}
                  >
                    <div className="min-w-0">
                      <div className="text-[13.5px] font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                        {rem.title}
                      </div>
                      <div
                        className="text-[12px] tabular-nums"
                        style={{ color: isDone ? 'var(--success)' : urgent ? 'var(--warn)' : 'var(--text-muted)' }}
                      >
                        {isDone
                          ? '本周期已处理'
                          : info.daysLeft === 0
                            ? `今天到期（${info.dueLabel}）`
                            : `还有 ${info.daysLeft} 天（${info.dueLabel}）`}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onCheckin(rem.id, info.cycleKey, !isDone)}
                      className="fluent-btn fluent-btn-secondary h-8 px-3 text-[12px] shrink-0"
                    >
                      {isDone ? '撤销' : '已处理'}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* All Rules list (collapsible) */}
      <section className="fluent-card overflow-hidden">
        <button
          type="button"
          onClick={() => setShowRules((v) => !v)}
          className="w-full px-4 py-3 flex items-center justify-between cursor-pointer hover:bg-[var(--bg-subtle)] transition-colors"
        >
          <span className="text-[13.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
            全部提醒规则（{reminders.length}）
          </span>
          {showRules ? (
            <ChevronUp size={16} style={{ color: 'var(--text-muted)' }} />
          ) : (
            <ChevronDown size={16} style={{ color: 'var(--text-muted)' }} />
          )}
        </button>

        {showRules && (
          <div className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
            {reminders.map((rem) => {
              const Icon = rem.type === 'med' ? Pill : rem.type === 'water' ? Droplets : CalendarClock;
              const desc =
                rem.type === 'med'
                  ? `每天 ${(rem.times || []).join('、')}`
                  : rem.type === 'water'
                    ? `每 ${rem.intervalMinutes} 分钟 · ${rem.startTime}–${rem.endTime}`
                    : rem.cycle === 'monthly'
                      ? `每月 ${rem.dayOfMonth} 号 · 提前 ${rem.remindDaysBefore} 天`
                      : `${rem.targetDate || '未设日期'} · 提前 ${rem.remindDaysBefore} 天`;

              return (
                <div
                  key={rem.id}
                  className="px-4 py-3 flex items-center gap-3 border-t"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  <Icon
                    size={16}
                    style={{ color: rem.enabled ? 'var(--accent)' : 'var(--text-muted)' }}
                    className="shrink-0"
                  />
                  <div className="flex-1 min-w-0">
                    <div
                      className="text-[13.5px] font-medium truncate"
                      style={{ color: rem.enabled ? 'var(--text-primary)' : 'var(--text-muted)' }}
                    >
                      {rem.title}
                    </div>
                    <div className="text-[12px] tabular-nums truncate" style={{ color: 'var(--text-muted)' }}>
                      {desc}
                      {rem.note ? ` · ${rem.note}` : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setEditing(rem);
                        setModalOpen(true);
                      }}
                      className="fluent-btn fluent-btn-ghost w-8 h-8"
                      aria-label="编辑提醒"
                      title="编辑"
                    >
                      <Pencil size={14} />
                    </button>
                    <button
                      type="button"
                      onClick={() => onDelete(rem.id)}
                      className="fluent-btn fluent-btn-ghost w-8 h-8"
                      aria-label="删除提醒"
                      title="删除"
                    >
                      <Trash2 size={14} />
                    </button>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={rem.enabled}
                      onClick={() => onUpdate(rem.id, { enabled: !rem.enabled })}
                      className="ml-1 w-10 h-[22px] rounded-full p-0.5 cursor-pointer transition-colors"
                      style={{
                        backgroundColor: rem.enabled ? 'var(--accent)' : 'var(--border-strong)',
                      }}
                      aria-label={rem.enabled ? '暂停提醒' : '开启提醒'}
                    >
                      <span
                        className="block w-[18px] h-[18px] rounded-full bg-white shadow transition-transform"
                        style={{
                          transform: rem.enabled ? 'translateX(18px)' : 'translateX(0)',
                        }}
                      />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {modalOpen && (
        <ReminderFormModal
          initial={editing}
          onSave={handleSaveModal}
          onClose={() => setModalOpen(false)}
        />
      )}
    </div>
  );
}
