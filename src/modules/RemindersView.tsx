import { useEffect, useMemo, useState } from 'react';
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

import { getBillDueSummary } from '../../server/schedule.mjs';
import { ReminderFormModal } from './ReminderFormModal';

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
  const [showRules, setShowRules] = useState(() => {
    try {
      return localStorage.getItem('lazybox.rulesOpen') === '1';
    } catch {
      return false;
    }
  });
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Reminder | null>(null);
  const [nowTs, setNowTs] = useState(() => Date.now());

  useEffect(() => {
    const t = setInterval(() => setNowTs(Date.now()), 60000);
    return () => clearInterval(t);
  }, []);

  const toggleRules = () => {
    setShowRules((v) => {
      const next = !v;
      try {
        localStorage.setItem('lazybox.rulesOpen', next ? '1' : '0');
      } catch {
        // ignore
      }
      return next;
    });
  };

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

  const nextSlotKey = useMemo(() => {
    const first = todayMedSlots.find((s) => !s.doneAt);
    return first ? `${first.rem.id}_${first.slotKey}` : null;
  }, [todayMedSlots]);

  const formatSlotDelta = (hhmm: string) => {
    const [hh, mm] = hhmm.split(':').map(Number);
    if (!Number.isFinite(hh) || !Number.isFinite(mm)) return '';
    const target = new Date(nowTs);
    target.setHours(hh, mm, 0, 0);
    const diffMin = Math.round((target.getTime() - nowTs) / 60000);
    const abs = Math.abs(diffMin);
    if (abs < 1) return '就是现在';
    const dur = abs >= 60
      ? (abs % 60 === 0 ? `${Math.floor(abs / 60)} 小时` : `${Math.floor(abs / 60)} 小时 ${abs % 60} 分`)
      : `${abs} 分钟`;
    return diffMin > 0 ? `还有 ${dur}` : `已过 ${dur}`;
  };

  const enabledRulesCount = useMemo(() => reminders.filter((r) => r.enabled).length, [reminders]);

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
            aria-label="试响一下提醒"
            title="试响一下提醒"
            className="fluent-btn fluent-btn-ghost h-9 px-2.5 sm:px-3 text-[13px]"
          >
            <Bell size={15} />
            <span className="hidden sm:inline">试响一下</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setEditing(null);
              setModalOpen(true);
            }}
            className="fluent-btn fluent-btn-secondary h-9 px-3.5 text-[13px]"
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
              const itemKey = `${rem.id}_${slotKey}`;
              const isNext = !isDone && itemKey === nextSlotKey;
              const deltaText = isNext ? formatSlotDelta(time) : '';
              return (
                <button
                  key={itemKey}
                  type="button"
                  onClick={() => onCheckin(rem.id, slotKey, !isDone)}
                  className="fluent-card p-3.5 sm:p-4 text-left flex items-center gap-3.5 sm:gap-4 cursor-pointer transition-transform hover:border-[var(--border-strong)] active:scale-[0.99] min-h-[68px] sm:min-h-[76px]"
                  style={{
                    backgroundColor: isDone
                      ? 'color-mix(in srgb, var(--success) 7%, var(--bg-surface))'
                      : 'var(--bg-surface)',
                    borderColor: isDone
                      ? 'var(--success-soft)'
                      : isNext
                        ? 'color-mix(in srgb, var(--accent) 45%, var(--border-hairline))'
                        : undefined,
                  }}
                >
                  <div
                    className="w-11 h-11 sm:w-12 sm:h-12 rounded-xl shrink-0 flex items-center justify-center transition-colors"
                    style={{
                      backgroundColor: isDone
                        ? 'var(--success-soft)'
                        : isNext
                          ? 'var(--accent)'
                          : 'var(--bg-subtle)',
                      color: isDone
                        ? 'var(--success)'
                        : isNext
                          ? 'var(--accent-fg)'
                          : 'var(--text-secondary)',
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
                    <div
                      className="text-[12px] mt-1.5 truncate tabular-nums"
                      style={{ color: isDone ? 'var(--success)' : 'var(--text-muted)' }}
                    >
                      {isDone ? (
                        `已服 · ${formatHM(doneAt!)} · 再点撤销`
                      ) : isNext ? (
                        <>
                          <span className="font-medium" style={{ color: 'var(--accent)' }}>{deltaText}</span>
                          {rem.note ? ` · ${rem.note}` : ''}
                        </>
                      ) : (
                        rem.note || '轻点打卡'
                      )}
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

          {waterGoal <= 12 ? (
            <div className="flex gap-1" role="progressbar" aria-valuenow={cupsToday} aria-valuemin={0} aria-valuemax={waterGoal}>
              {Array.from({ length: waterGoal }, (_, i) => (
                <div
                  key={i}
                  className="h-2 flex-1 rounded-full transition-colors duration-200"
                  style={{
                    backgroundColor: i < cupsToday
                      ? (waterPct >= 100 ? 'var(--success)' : 'var(--accent)')
                      : 'var(--bg-subtle)',
                  }}
                />
              ))}
            </div>
          ) : (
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
          )}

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
              className="flex-1 flex items-center justify-center py-3 text-[13px]"
              style={{ color: 'var(--text-muted)' }}
            >
              <span>暂无到期提醒 · </span>
              <button
                type="button"
                onClick={() => {
                  setEditing(null);
                  setModalOpen(true);
                }}
                className="font-medium cursor-pointer hover:underline ml-0.5"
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
          onClick={toggleRules}
          className="w-full px-4 py-3 flex items-center justify-between cursor-pointer hover:bg-[var(--bg-subtle)] transition-colors"
        >
          <span className="flex items-center gap-2">
            <span className="text-[13.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
              全部提醒规则
            </span>
            <span className="text-[12px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
              {enabledRulesCount}/{reminders.length} 启用
            </span>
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
