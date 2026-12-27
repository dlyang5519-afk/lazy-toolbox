import { Monitor, Moon, QrCode, Settings, Sun } from 'lucide-react';
import { TOOLBOX_MODULES } from '../modules/registry';
import type { ModuleId, ThemePreference } from '../types';

interface SidebarProps {
  activeModule: ModuleId;
  onSelect: (id: ModuleId) => void;
  pendingCount: number;
  clipCount: number;
  theme: ThemePreference;
  onCycleTheme: () => void;
  onOpenQr: () => void;
  onOpenSettings: () => void;
}

export function Sidebar({
  activeModule,
  onSelect,
  pendingCount,
  clipCount,
  theme,
  onCycleTheme,
  onOpenQr,
  onOpenSettings,
}: SidebarProps) {
  const ThemeIcon = theme === 'light' ? Sun : theme === 'dark' ? Moon : Monitor;
  const themeLabel = theme === 'light' ? '浅色' : theme === 'dark' ? '深色' : '跟随系统';

  return (
    <aside
      className="hidden md:flex md:flex-col w-[224px] shrink-0 h-full select-none border-r"
      style={{
        backgroundColor: 'var(--bg-rail)',
        borderColor: 'var(--border-hairline)',
      }}
    >
      {/* Brand header */}
      <div className="px-4 pt-5 pb-4 flex items-center gap-2.5">
        <div
          className="w-8 h-8 rounded-[9px] flex items-center justify-center shrink-0"
          style={{ backgroundColor: 'var(--accent)' }}
        >
          <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" aria-hidden="true">
            <rect x="3" y="3" width="7.5" height="7.5" rx="2" fill="currentColor" style={{ color: 'var(--accent-fg)' }} />
            <rect x="13.5" y="3" width="7.5" height="7.5" rx="2" fill="currentColor" fillOpacity="0.65" style={{ color: 'var(--accent-fg)' }} />
            <rect x="3" y="13.5" width="7.5" height="7.5" rx="2" fill="currentColor" fillOpacity="0.65" style={{ color: 'var(--accent-fg)' }} />
            <rect x="13.5" y="13.5" width="7.5" height="7.5" rx="2" fill="currentColor" fillOpacity="0.92" style={{ color: 'var(--accent-fg)' }} />
          </svg>
        </div>
        <div className="min-w-0">
          <div className="text-[14px] font-semibold tracking-tight truncate" style={{ color: 'var(--text-primary)' }}>
            懒人工具箱
          </div>
        </div>
      </div>

      {/* Navigation items */}
      <nav className="flex-1 px-2.5 space-y-1" aria-label="主导航">
        {TOOLBOX_MODULES.map((mod) => {
          const Icon = mod.icon;
          const active = activeModule === mod.id;
          const badge =
            mod.id === 'reminders' && pendingCount > 0
              ? pendingCount
              : mod.id === 'clipboard' && clipCount > 0
                ? clipCount
                : 0;

          return (
            <button
              key={mod.id}
              type="button"
              onClick={() => onSelect(mod.id)}
              aria-current={active ? 'page' : undefined}
              className="relative w-full h-10 px-3 rounded-[8px] flex items-center gap-3 text-[13.5px] cursor-pointer transition-colors"
              style={{
                backgroundColor: active ? 'var(--bg-surface)' : 'transparent',
                color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                fontWeight: active ? 600 : 500,
                boxShadow: active ? 'var(--shadow-card)' : 'none',
                border: active ? '1px solid var(--border-hairline)' : '1px solid transparent',
              }}
            >
              {active && (
                <span
                  aria-hidden="true"
                  className="absolute left-0 top-2.5 bottom-2.5 w-[3px] rounded-full"
                  style={{ backgroundColor: 'var(--accent)' }}
                />
              )}
              <Icon
                size={17}
                strokeWidth={active ? 2.1 : 1.8}
                style={{ color: active ? 'var(--accent)' : 'var(--text-muted)' }}
              />
              <span className="flex-1 text-left truncate">{mod.label}</span>
              {badge > 0 && (
                <span
                  className="tabular-nums text-[11px] font-semibold px-1.5 py-0.5 rounded-full leading-none"
                  style={{
                    backgroundColor: mod.id === 'reminders' ? 'var(--warn-soft)' : 'var(--bg-subtle)',
                    color: mod.id === 'reminders' ? 'var(--warn)' : 'var(--text-muted)',
                  }}
                >
                  {badge > 99 ? '99+' : badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Bottom utilities */}
      <div
        className="px-2.5 py-3 border-t space-y-1"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        <button
          type="button"
          onClick={onOpenQr}
          className="w-full h-9 px-3 rounded-[8px] flex items-center gap-2.5 text-[13px] cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
          style={{ color: 'var(--text-secondary)' }}
        >
          <QrCode size={16} />
          <span className="flex-1 text-left">手机扫码连接</span>
        </button>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onCycleTheme}
            className="flex-1 h-9 px-3 rounded-[8px] flex items-center gap-2.5 text-[13px] cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--text-secondary)' }}
            title="切换外观主题"
          >
            <ThemeIcon size={16} />
            <span className="truncate">{themeLabel}</span>
          </button>
          <button
            type="button"
            onClick={onOpenSettings}
            className="h-9 w-9 rounded-[8px] flex items-center justify-center cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--text-secondary)' }}
            aria-label="设置"
            title="设置"
          >
            <Settings size={16} />
          </button>
        </div>
      </div>
    </aside>
  );
}
