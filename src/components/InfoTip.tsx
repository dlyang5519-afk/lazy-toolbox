import { useEffect, useRef, useState } from 'react';
import { CircleAlert } from 'lucide-react';

interface InfoTipProps {
  text: string;
  side?: 'top' | 'bottom';
  align?: 'left' | 'center' | 'right';
}

export function InfoTip({ text, side = 'bottom', align = 'left' }: InfoTipProps) {
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);
  const open = hovered || pinned;

  useEffect(() => {
    if (!pinned) return;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setPinned(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPinned(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [pinned]);

  const verticalClass = side === 'top' ? 'bottom-full mb-1.5' : 'top-full mt-1.5';
  const alignClass =
    align === 'right'
      ? 'right-0'
      : align === 'center'
        ? 'left-1/2 -translate-x-1/2'
        : 'left-0';

  return (
    <span
      ref={rootRef}
      className="relative inline-flex items-center align-middle"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <button
        type="button"
        aria-label="说明"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setPinned((v) => !v);
        }}
        className="w-5 h-5 inline-flex items-center justify-center rounded-full cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
        style={{ color: open ? 'var(--accent)' : 'var(--text-muted)' }}
      >
        <CircleAlert size={14} />
      </button>

      {open && (
        <span
          role="tooltip"
          onClick={(e) => e.stopPropagation()}
          className={`absolute ${verticalClass} ${alignClass} z-[70] w-60 max-w-[calc(100vw-48px)] p-2.5 rounded-xl text-[12px] font-normal leading-relaxed whitespace-normal text-left`}
          style={{
            backgroundColor: 'var(--bg-surface)',
            border: '1px solid var(--border-strong)',
            color: 'var(--text-secondary)',
            boxShadow: 'var(--shadow-modal)',
          }}
        >
          {text}
        </span>
      )}
    </span>
  );
}
