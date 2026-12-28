import { TOOLBOX_MODULES } from '../modules/registry';
import type { ModuleId } from '../types';

interface MobileTabBarProps {
  activeModule: ModuleId;
  onSelect: (id: ModuleId) => void;
  pendingCount: number;
}

export function MobileTabBar({ activeModule, onSelect, pendingCount }: MobileTabBarProps) {
  return (
    <nav
      aria-label="底部导航"
      className="md:hidden fixed bottom-0 left-0 right-0 z-30 border-t backdrop-blur-md"
      style={{
        backgroundColor: 'color-mix(in srgb, var(--bg-surface) 90%, transparent)',
        borderColor: 'var(--border-hairline)',
        paddingBottom: 'env(safe-area-inset-bottom, 0px)',
      }}
    >
      <div className="grid grid-cols-5 h-[60px]">
        {TOOLBOX_MODULES.map((mod) => {
          const Icon = mod.icon;
          const active = activeModule === mod.id;
          return (
            <button
              key={mod.id}
              type="button"
              onClick={() => onSelect(mod.id)}
              aria-current={active ? 'page' : undefined}
              className="relative flex flex-col items-center justify-center gap-0.5 cursor-pointer transition-colors min-h-[48px]"
              style={{
                color: active ? 'var(--accent)' : 'var(--text-muted)',
              }}
            >
              {active && (
                <span
                  aria-hidden="true"
                  className="absolute bottom-1 w-4 h-[2.5px] rounded-full"
                  style={{ backgroundColor: 'var(--accent)' }}
                />
              )}
              <span className="relative flex items-center justify-center transition-transform active:scale-95">
                <Icon size={20} strokeWidth={active ? 2.2 : 1.8} />
                {mod.id === 'reminders' && pendingCount > 0 && (
                  <span
                    className="absolute -top-1 -right-2 min-w-[16px] h-4 px-1 rounded-full text-[10px] font-bold flex items-center justify-center tabular-nums"
                    style={{
                      backgroundColor: 'var(--warn)',
                      color: '#FFFFFF',
                    }}
                  >
                    {pendingCount > 9 ? '9+' : pendingCount}
                  </span>
                )}
              </span>
              <span className="text-[11px] font-medium leading-tight">{mod.shortLabel}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
