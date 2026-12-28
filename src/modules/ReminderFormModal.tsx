import { useState } from 'react';
import {
  CalendarClock,
  Check,
  Droplets,
  Pill,
  Plus,
  X,
} from 'lucide-react';
import type { Reminder } from '../types';
import { getTodayKey } from '../lib/format';

interface ReminderFormModalProps {
  initial: Reminder | null;
  onSave: (payload: Partial<Reminder>, editId?: string) => Promise<void>;
  onClose: () => void;
}

export function ReminderFormModal({ initial, onSave, onClose }: ReminderFormModalProps) {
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

