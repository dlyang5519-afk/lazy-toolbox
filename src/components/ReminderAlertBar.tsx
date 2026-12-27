import { BellRing, Check, Clock, X } from 'lucide-react';
import type { DueReminderEvent } from '../types';

interface ReminderAlertBarProps {
  alert: DueReminderEvent | null;
  onComplete: (alert: DueReminderEvent) => void;
  onSnooze: (alert: DueReminderEvent) => void;
  onDismiss: () => void;
}

export function ReminderAlertBar({
  alert,
  onComplete,
  onSnooze,
  onDismiss,
}: ReminderAlertBarProps) {
  if (!alert) return null;

  return (
    <div
      role="alertdialog"
      aria-live="assertive"
      className="fixed top-3 left-3 right-3 md:left-auto md:right-5 md:top-5 md:w-[400px] z-50 fluent-card p-4 animate-soft-in"
      style={{
        boxShadow: 'var(--shadow-modal)',
        borderColor: 'var(--accent)',
      }}
    >
      <div className="flex items-start gap-3">
        <div
          className="w-10 h-10 rounded-xl shrink-0 flex items-center justify-center"
          style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
        >
          <BellRing size={20} />
        </div>
        <div className="flex-1 min-w-0">
          <div className="text-[14.5px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
            {alert.title}
          </div>
          <div className="text-[13px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>
            {alert.message}
          </div>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          className="p-1.5 rounded-lg cursor-pointer hover:bg-[var(--bg-subtle)]"
          style={{ color: 'var(--text-muted)' }}
          aria-label="关闭提醒"
        >
          <X size={16} />
        </button>
      </div>

      <div className="flex items-center gap-2 mt-3.5">
        <button
          type="button"
          onClick={() => onComplete(alert)}
          className="fluent-btn fluent-btn-primary h-10 flex-1 text-[13.5px]"
        >
          <Check size={16} />
          {alert.type === 'water' ? '喝了 +1 杯' : alert.type === 'med' ? '吃了，打卡' : '已处理'}
        </button>
        {!alert.isTest && (
          <button
            type="button"
            onClick={() => onSnooze(alert)}
            className="fluent-btn fluent-btn-secondary h-10 px-3.5 text-[13px]"
          >
            <Clock size={15} />
            10 分钟后
          </button>
        )}
      </div>
    </div>
  );
}
