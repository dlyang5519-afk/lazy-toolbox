import { AlertCircle, CheckCircle2, Info } from 'lucide-react';

export interface ToastItem {
  id: number;
  message: string;
  tone: 'info' | 'success' | 'error';
  actionLabel?: string;
  onAction?: () => void;
}

export function ToastHost({ toasts }: { toasts: ToastItem[] }) {
  if (toasts.length === 0) return null;

  return (
    <div
      className="fixed bottom-[76px] md:bottom-5 left-1/2 -translate-x-1/2 z-50 flex flex-col items-center gap-2 pointer-events-none px-4 w-full max-w-md"
      aria-live="polite"
    >
      {toasts.map((t) => {
        const Icon =
          t.tone === 'success'
            ? CheckCircle2
            : t.tone === 'error'
              ? AlertCircle
              : Info;
        const iconColor =
          t.tone === 'success'
            ? 'var(--success)'
            : t.tone === 'error'
              ? 'var(--danger)'
              : 'var(--accent)';
        return (
          <div
            key={t.id}
            className="pointer-events-auto fluent-card px-3.5 py-2.5 flex items-center gap-2.5 animate-soft-in text-[13px]"
            style={{
              boxShadow: 'var(--shadow-modal)',
              color: 'var(--text-primary)',
            }}
          >
            <Icon size={16} style={{ color: iconColor }} className="shrink-0" />
            <span className="truncate max-w-[260px]">{t.message}</span>
            {t.actionLabel && t.onAction && (
              <button
                type="button"
                onClick={t.onAction}
                className="ml-1 text-[12.5px] font-semibold cursor-pointer hover:underline shrink-0"
                style={{ color: 'var(--accent)' }}
              >
                {t.actionLabel}
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
