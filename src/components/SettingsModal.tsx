import { useEffect, useState } from 'react';
import { Bell, Check, Monitor, Moon, Sun, X } from 'lucide-react';
import type { AppSettings, DockSettings, DockWidgetFlags, HotkeyStatus, ThemePreference } from '../types';
import { api } from '../api';
import { androidBridge, type NativeSyncStatus } from '../lib/androidBridge';
import { InfoTip } from './InfoTip';

interface SettingsModalProps {
  open: boolean;
  settings: AppSettings;
  theme: ThemePreference;
  onThemeChange: (t: ThemePreference) => void;
  onSaveSettings: (patch: Partial<AppSettings>) => Promise<void>;
  onToast: (msg: string, tone?: 'info' | 'success' | 'error') => void;
  onClose: () => void;
}

export function SettingsModal({
  open,
  settings,
  theme,
  onThemeChange,
  onSaveSettings,
  onToast,
  onClose,
}: SettingsModalProps) {
  const [pushUrl, setPushUrl] = useState(settings.pushUrl || '');
  const [githubMirror, setGithubMirror] = useState(settings.githubMirror || 'https://gh-proxy.com/');
  const [autoLaunch, setAutoLaunch] = useState(false);
  const [autoLaunchBusy, setAutoLaunchBusy] = useState(false);
  const [hotkeyStatus, setHotkeyStatus] = useState<HotkeyStatus | null>(null);
  const [androidSync, setAndroidSync] = useState<NativeSyncStatus | null>(null);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);

  const isDesktop = Boolean(window.lazyDesktop?.isDesktop);
  const isAndroidNative = androidBridge.isAvailable();

  useEffect(() => {
    if (!open) return;
    setPushUrl(settings.pushUrl || '');
    setGithubMirror(settings.githubMirror || 'https://gh-proxy.com/');
    if (window.lazyDesktop?.getAutoLaunch) {
      window.lazyDesktop
        .getAutoLaunch()
        .then((val) => setAutoLaunch(Boolean(val)))
        .catch(() => {});
    }
    if (window.lazyDesktop?.getHotkeyStatus) {
      window.lazyDesktop
        .getHotkeyStatus()
        .then((st) => setHotkeyStatus(st))
        .catch(() => {});
    }
    if (androidBridge.isAvailable()) {
      androidBridge.getSyncStatus().then(setAndroidSync).catch(() => {});
    }
  }, [open, settings]);

  if (!open) return null;

  const handleToggleAutoLaunch = async () => {
    if (!window.lazyDesktop?.setAutoLaunch || autoLaunchBusy) return;
    const next = !autoLaunch;
    setAutoLaunchBusy(true);
    try {
      const actual = await window.lazyDesktop.setAutoLaunch(next);
      setAutoLaunch(Boolean(actual));
      onToast(actual ? '已开启开机自启动' : '已关闭开机自启动', 'success');
    } catch (err) {
      onToast((err as Error).message, 'error');
    } finally {
      setAutoLaunchBusy(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    try {
      const res = await api.testNotify();
      if (res.pushResult?.error) {
        onToast(`电脑弹窗已发出，但手机推送失败：${res.pushResult.error}`, 'error');
      } else if (res.pushResult?.ok) {
        onToast('已发出测试提醒（含手机推送）', 'success');
      } else {
        onToast('已发出测试提醒', 'success');
      }
    } catch (err) {
      onToast((err as Error).message, 'error');
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSaveSettings({
        pushUrl: pushUrl.trim(),
        githubMirror: githubMirror.trim() || 'https://gh-proxy.com/',
      });
      onToast('设置已保存', 'success');
      onClose();
    } catch (err) {
      onToast((err as Error).message, 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/35 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="设置"
        className="w-full max-w-[440px] max-h-[90vh] overflow-y-auto fluent-card p-5 animate-soft-in"
        style={{ backgroundColor: 'var(--bg-surface)', boxShadow: 'var(--shadow-modal)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-[16px] font-semibold" style={{ color: 'var(--text-primary)' }}>
            偏好设置
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="fluent-btn fluent-btn-ghost w-8 h-8"
            aria-label="关闭"
          >
            <X size={16} />
          </button>
        </div>

        <div className="space-y-4">
          {/* Theme */}
          <section>
            <div className="text-[13px] font-medium mb-2" style={{ color: 'var(--text-primary)' }}>
              外观主题
            </div>
            <div
              className="grid grid-cols-3 gap-1 p-1 rounded-xl"
              style={{ backgroundColor: 'var(--bg-subtle)' }}
            >
              {(
                [
                  { id: 'system', label: '跟随系统', icon: Monitor },
                  { id: 'light', label: '浅色', icon: Sun },
                  { id: 'dark', label: '深色', icon: Moon },
                ] as const
              ).map((opt) => {
                const Icon = opt.icon;
                const active = theme === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onThemeChange(opt.id)}
                    className="h-9 rounded-lg text-[13px] font-medium flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                    style={{
                      backgroundColor: active ? 'var(--bg-surface)' : 'transparent',
                      color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                      border: active ? '1px solid var(--border-strong)' : '1px solid transparent',
                      boxShadow: active ? 'var(--shadow-card)' : 'none',
                    }}
                  >
                    <Icon size={14} />
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </section>

          {/* Switches */}
          <section
            className="rounded-xl border divide-y"
            style={{
              borderColor: 'var(--border-hairline)',
              backgroundColor: 'var(--bg-subtle)',
            }}
          >
            {isDesktop && (
              <div className="px-3.5 py-2.5 flex items-center justify-between gap-3" style={{ borderColor: 'var(--border-hairline)' }}>
                <div className="flex items-center gap-1.5 text-[13px] font-medium" style={{ color: 'var(--text-primary)' }}>
                  <span>开机自启动</span>
                  <InfoTip text="开机后静默缩在右下角托盘，不弹主窗口" />
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={autoLaunch}
                  disabled={autoLaunchBusy}
                  onClick={handleToggleAutoLaunch}
                  className="w-11 h-6 rounded-full p-0.5 cursor-pointer transition-colors shrink-0"
                  style={{
                    backgroundColor: autoLaunch ? 'var(--accent)' : 'var(--border-strong)',
                  }}
                >
                  <span
                    className="block w-5 h-5 rounded-full bg-white shadow transition-transform"
                    style={{
                      transform: autoLaunch ? 'translateX(20px)' : 'translateX(0)',
                    }}
                  />
                </button>
              </div>
            )}

            <div className="px-3.5 py-2.5 flex items-center justify-between gap-3" style={{ borderColor: 'var(--border-hairline)' }}>
              <div className="flex items-center gap-1.5 text-[13px] font-medium" style={{ color: 'var(--text-primary)' }}>
                <span>桌面提醒弹窗</span>
                <InfoTip text="到点在右下角弹出卡片，可直接点一下打卡" />
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleTest}
                  disabled={testing}
                  className="fluent-btn fluent-btn-secondary h-7 px-2.5 text-[12px]"
                >
                  <Bell size={12} />
                  {testing ? '发送中' : '测试'}
                </button>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.pcNativeToast}
                  onClick={() => onSaveSettings({ pcNativeToast: !settings.pcNativeToast })}
                  className="w-11 h-6 rounded-full p-0.5 cursor-pointer transition-colors"
                  style={{
                    backgroundColor: settings.pcNativeToast ? 'var(--accent)' : 'var(--border-strong)',
                  }}
                >
                  <span
                    className="block w-5 h-5 rounded-full bg-white shadow transition-transform"
                    style={{
                      transform: settings.pcNativeToast ? 'translateX(20px)' : 'translateX(0)',
                    }}
                  />
                </button>
              </div>
            </div>

            <div className="px-3.5 py-2.5 flex items-center justify-between gap-3" style={{ borderColor: 'var(--border-hairline)' }}>
              <div className="flex items-center gap-1.5 text-[13px] font-medium" style={{ color: 'var(--text-primary)' }}>
                <span>剪贴板自动同步</span>
                <InfoTip text="电脑 Ctrl+C 自动同步到中转站；手机发来的内容自动写入电脑剪贴板，直接 Ctrl+V 即可粘贴" />
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={settings.autoSyncClipboard !== false}
                onClick={() =>
                  onSaveSettings({ autoSyncClipboard: settings.autoSyncClipboard === false })
                }
                className="w-11 h-6 rounded-full p-0.5 cursor-pointer transition-colors shrink-0"
                style={{
                  backgroundColor:
                    settings.autoSyncClipboard !== false ? 'var(--accent)' : 'var(--border-strong)',
                }}
              >
                <span
                  className="block w-5 h-5 rounded-full bg-white shadow transition-transform"
                  style={{
                    transform:
                      settings.autoSyncClipboard !== false ? 'translateX(20px)' : 'translateX(0)',
                  }}
                />
              </button>
            </div>
          </section>

          {/* Android Native Background Sync */}
          {isAndroidNative && androidSync && (
            <section
              className="rounded-xl border divide-y"
              style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-subtle)' }}
            >
              <div className="px-3.5 py-2.5 flex items-center justify-between gap-3" style={{ borderColor: 'var(--border-hairline)' }}>
                <div className="flex items-center gap-1.5 text-[13px] font-medium" style={{ color: 'var(--text-primary)' }}>
                  <span>后台自动写入剪贴板</span>
                  <InfoTip text="电脑复制后手机自动进剪贴板；可在手机设置放行后台运行防杀" />
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={androidSync.bgSyncEnabled}
                  onClick={async () => {
                    const next = await androidBridge.configureSync({ bgSyncEnabled: !androidSync.bgSyncEnabled });
                    if (next) setAndroidSync(next);
                  }}
                  className="w-11 h-6 rounded-full p-0.5 cursor-pointer transition-colors shrink-0"
                  style={{ backgroundColor: androidSync.bgSyncEnabled ? 'var(--accent)' : 'var(--border-strong)' }}
                >
                  <span
                    className="block w-5 h-5 rounded-full bg-white shadow transition-transform"
                    style={{ transform: androidSync.bgSyncEnabled ? 'translateX(20px)' : 'translateX(0)' }}
                  />
                </button>
              </div>
              <div className="px-3.5 py-2.5 flex items-center justify-between gap-3" style={{ borderColor: 'var(--border-hairline)' }}>
                <div className="flex items-center gap-1.5 text-[13px] font-medium" style={{ color: 'var(--text-primary)' }}>
                  <span>电脑图片顺手存相册</span>
                  <InfoTip text="电脑复制图片后自动落到 Pictures/懒人工具箱，切微信点 + 就能直接发" />
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={androidSync.autoSaveImagesToGallery}
                  onClick={async () => {
                    const next = await androidBridge.configureSync({
                      autoSaveImagesToGallery: !androidSync.autoSaveImagesToGallery,
                    });
                    if (next) setAndroidSync(next);
                  }}
                  className="w-11 h-6 rounded-full p-0.5 cursor-pointer transition-colors shrink-0"
                  style={{ backgroundColor: androidSync.autoSaveImagesToGallery ? 'var(--accent)' : 'var(--border-strong)' }}
                >
                  <span
                    className="block w-5 h-5 rounded-full bg-white shadow transition-transform"
                    style={{ transform: androidSync.autoSaveImagesToGallery ? 'translateX(20px)' : 'translateX(0)' }}
                  />
                </button>
              </div>
              <div className="px-3.5 py-2.5 flex items-center justify-between gap-3" style={{ borderColor: 'var(--border-hairline)' }}>
                <div className="flex items-center gap-1.5 text-[13px] font-medium" style={{ color: 'var(--text-primary)' }}>
                  <span>截图自动同步电脑</span>
                  <InfoTip text="在家连上电脑时，手机刚截的图自动进电脑剪贴板，电脑直接 Ctrl+V 粘贴" />
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(androidSync.autoSyncScreenshots)}
                  onClick={async () => {
                    const target = !androidSync.autoSyncScreenshots;
                    if (target && !androidSync.storageAllowed) {
                      await androidBridge.requestStoragePermission();
                    }
                    const next = await androidBridge.configureSync({ autoSyncScreenshots: target });
                    if (next) setAndroidSync(next);
                  }}
                  className="w-11 h-6 rounded-full p-0.5 cursor-pointer transition-colors shrink-0"
                  style={{ backgroundColor: androidSync.autoSyncScreenshots ? 'var(--accent)' : 'var(--border-strong)' }}
                >
                  <span
                    className="block w-5 h-5 rounded-full bg-white shadow transition-transform"
                    style={{ transform: androidSync.autoSyncScreenshots ? 'translateX(20px)' : 'translateX(0)' }}
                  />
                </button>
              </div>
              {!androidSync.notificationsAllowed && (
                <div className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                  <span className="text-[12.5px]" style={{ color: 'var(--warn)' }}>
                    需允许通知以保持后台同步与闹钟
                  </span>
                  <button
                    type="button"
                    onClick={async () => {
                      const next = await androidBridge.requestNotificationPermission();
                      if (next) setAndroidSync(next);
                    }}
                    className="fluent-btn fluent-btn-secondary h-7 px-2.5 text-[12px]"
                  >
                    去开启
                  </button>
                </div>
              )}
              {androidSync.exactAlarmAllowed === false && (
                <div className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                  <span className="text-[12.5px]" style={{ color: 'var(--warn)' }}>
                    开启「精确闹钟」后锁屏准点响
                  </span>
                  <button
                    type="button"
                    onClick={async () => {
                      const next = await androidBridge.openExactAlarmSettings();
                      if (next) setAndroidSync(next);
                    }}
                    className="fluent-btn fluent-btn-secondary h-7 px-2.5 text-[12px]"
                  >
                    去开启
                  </button>
                </div>
              )}
              <div className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[13px] font-medium" style={{ color: 'var(--text-primary)' }}>
                  <span>原生闹钟提醒测试</span>
                  <InfoTip text="锁屏、划掉后台、重启手机都会准点响；桌面长按可添加 4×2 懒人小组件" />
                </div>
                <button
                  type="button"
                  onClick={() => androidBridge.testNativeReminder('med')}
                  className="fluent-btn fluent-btn-secondary h-7 px-2.5 text-[12px]"
                >
                  <Bell size={12} />
                  测试
                </button>
              </div>
            </section>
          )}

          {/* Global Hotkeys (desktop only) */}
          {isDesktop && (() => {
            const hotkeyDefs: Array<{
              field: 'launcherHotkey' | 'clipboardHotkey' | 'pasteFileHotkey' | 'pinImageHotkey' | 'topmostHotkey' | 'desktopPeekHotkey';
              regField: 'launcherRegistered' | 'clipboardRegistered' | 'pasteFileRegistered' | 'pinImageRegistered' | 'topmostRegistered' | 'desktopPeekRegistered';
              label: string;
              defaultKey: string;
              options: readonly string[];
            }> = [
              { field: 'launcherHotkey', regField: 'launcherRegistered', label: '快启面板', defaultKey: 'Alt+Q', options: ['Alt+Q', 'Alt+Space', 'Ctrl+Space', 'off'] },
              { field: 'clipboardHotkey', regField: 'clipboardRegistered', label: '剪贴板历史', defaultKey: 'Alt+V', options: ['Alt+V', 'Ctrl+Shift+V', 'Alt+C', 'off'] },
              { field: 'pasteFileHotkey', regField: 'pasteFileRegistered', label: '贴图/文字成文件', defaultKey: 'Alt+S', options: ['Alt+S', 'Ctrl+Alt+V', 'Ctrl+Alt+S', 'off'] },
              { field: 'pinImageHotkey', regField: 'pinImageRegistered', label: '图片悬浮贴屏', defaultKey: 'Alt+P', options: ['Alt+P', 'F3', 'Alt+F2', 'off'] },
              { field: 'topmostHotkey', regField: 'topmostRegistered', label: '窗口一键置顶', defaultKey: 'Alt+T', options: ['Alt+T', 'Ctrl+Alt+T', 'Alt+W', 'off'] },
              { field: 'desktopPeekHotkey', regField: 'desktopPeekRegistered', label: '桌面闪现', defaultKey: 'Alt+D', options: ['Alt+D', 'Alt+X', 'Ctrl+Alt+D', 'off'] },
            ];
            return (
              <section className="space-y-2.5">
                <div className="flex items-center gap-1.5">
                  <span className="text-[13px] font-medium" style={{ color: 'var(--text-primary)' }}>
                    全局快捷键
                  </span>
                  <InfoTip text="随时在任意窗口触发；贴图成文件在文件夹里直接存进当前文件夹，否则存桌面" />
                </div>

                <div
                  className="rounded-xl border divide-y"
                  style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-subtle)' }}
                >
                  {hotkeyDefs.map((def) => {
                    const current = settings[def.field] || def.defaultKey;
                    const registered = hotkeyStatus?.[def.regField];
                    return (
                      <div key={def.field} className="px-3 py-2 flex flex-wrap items-center justify-between gap-2" style={{ borderColor: 'var(--border-hairline)' }}>
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-[12.5px] font-medium" style={{ color: 'var(--text-primary)' }}>
                            {def.label}
                          </span>
                          {hotkeyStatus && current !== 'off' && (
                            <span
                              className="text-[10.5px] font-medium"
                              style={{ color: registered ? 'var(--success)' : 'var(--warn)' }}
                            >
                              {registered ? '已生效' : '冲突'}
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {def.options.map((key) => {
                            const active = current === key;
                            return (
                              <button
                                key={key}
                                type="button"
                                onClick={() => onSaveSettings({ [def.field]: key }).then(() => {
                                  setTimeout(() => {
                                    window.lazyDesktop?.getHotkeyStatus?.().then(setHotkeyStatus).catch(() => {});
                                  }, 150);
                                })}
                                className="h-7 px-2.5 rounded-md text-[11.5px] font-medium cursor-pointer border transition-colors"
                                style={{
                                  backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-surface)',
                                  borderColor: active ? 'var(--accent)' : 'var(--border-hairline)',
                                  color: active ? 'var(--accent)' : 'var(--text-secondary)',
                                }}
                              >
                                {key === 'off' ? '关闭' : key}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })()}

          {/* Side-edge floating dock (desktop only) */}
          {isDesktop && (() => {
            const defaultDock: DockSettings = {
              enabled: true,
              edge: 'right',
              yRatio: 0.42,
              triggerMode: 'hover',
              hideInFullscreen: true,
              widgets: {
                clipboard: true,
                dropZone: true,
                shelf: true,
                windowControl: true,
                quickActions: true,
                quickCheckin: true,
                keepAwake: false,
              },
            };
            const curDock: DockSettings = {
              ...defaultDock,
              ...(settings.dock || {}),
              widgets: { ...defaultDock.widgets, ...(settings.dock?.widgets || {}) },
            };
            const updateDock = (patch: Partial<DockSettings>) =>
              onSaveSettings({
                dock: {
                  ...curDock,
                  ...patch,
                  widgets: { ...curDock.widgets, ...(patch.widgets || {}) },
                },
              });
            const widgetDefs: Array<{ key: keyof DockWidgetFlags; label: string }> = [
              { key: 'clipboard', label: '最新剪贴板' },
              { key: 'shelf', label: '文件暂存架' },
              { key: 'windowControl', label: '窗口管控' },
              { key: 'dropZone', label: '拖拽投递' },
              { key: 'quickCheckin', label: '快捷打卡' },
              { key: 'quickActions', label: '快捷入口' },
              { key: 'keepAwake', label: '屏幕常亮' },
            ];
            return (
              <section
                className="rounded-xl border p-3.5 space-y-3"
                style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-subtle)' }}
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-1.5 text-[13px] font-medium" style={{ color: 'var(--text-primary)' }}>
                    <span>侧边悬浮窗</span>
                    <InfoTip text="贴在屏幕边缘的半透明小耳朵，平时不挡视线，悬停或拖文件自动滑出" />
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={curDock.enabled}
                    onClick={() => updateDock({ enabled: !curDock.enabled })}
                    className="w-11 h-6 rounded-full p-0.5 cursor-pointer transition-colors shrink-0"
                    style={{ backgroundColor: curDock.enabled ? 'var(--accent)' : 'var(--border-strong)' }}
                  >
                    <span
                      className="block w-5 h-5 rounded-full bg-white shadow transition-transform"
                      style={{ transform: curDock.enabled ? 'translateX(20px)' : 'translateX(0)' }}
                    />
                  </button>
                </div>

                {curDock.enabled && (
                  <div className="space-y-2.5 pt-1 border-t" style={{ borderColor: 'var(--border-hairline)' }}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12.5px]" style={{ color: 'var(--text-secondary)' }}>贴边位置</span>
                      <div className="flex gap-1.5">
                        {([
                          { id: 'left', label: '左侧' },
                          { id: 'right', label: '右侧' },
                        ] as const).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => updateDock({ edge: opt.id })}
                            className="h-7 px-3 rounded-lg text-[12px] font-medium cursor-pointer border transition-colors"
                            style={{
                              backgroundColor: curDock.edge === opt.id ? 'var(--accent-soft)' : 'var(--bg-surface)',
                              borderColor: curDock.edge === opt.id ? 'var(--accent)' : 'var(--border-hairline)',
                              color: curDock.edge === opt.id ? 'var(--accent)' : 'var(--text-secondary)',
                            }}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12.5px]" style={{ color: 'var(--text-secondary)' }}>展开方式</span>
                      <div className="flex gap-1.5">
                        {([
                          { id: 'hover', label: '悬停滑出' },
                          { id: 'click', label: '点击展开' },
                        ] as const).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => updateDock({ triggerMode: opt.id })}
                            className="h-7 px-3 rounded-lg text-[12px] font-medium cursor-pointer border transition-colors"
                            style={{
                              backgroundColor: curDock.triggerMode === opt.id ? 'var(--accent-soft)' : 'var(--bg-surface)',
                              borderColor: curDock.triggerMode === opt.id ? 'var(--accent)' : 'var(--border-hairline)',
                              color: curDock.triggerMode === opt.id ? 'var(--accent)' : 'var(--text-secondary)',
                            }}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12.5px]" style={{ color: 'var(--text-secondary)' }}>全屏自动隐身</span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={curDock.hideInFullscreen}
                        onClick={() => updateDock({ hideInFullscreen: !curDock.hideInFullscreen })}
                        className="w-10 h-5.5 rounded-full p-0.5 cursor-pointer transition-colors shrink-0"
                        style={{ backgroundColor: curDock.hideInFullscreen ? 'var(--accent)' : 'var(--border-strong)' }}
                      >
                        <span
                          className="block w-4.5 h-4.5 rounded-full bg-white shadow transition-transform"
                          style={{ transform: curDock.hideInFullscreen ? 'translateX(18px)' : 'translateX(0)' }}
                        />
                      </button>
                    </div>

                    <div className="space-y-1.5">
                      <div className="text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                        悬浮窗卡片（自选）
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {widgetDefs.map((def) => {
                          const active = Boolean(curDock.widgets[def.key]);
                          return (
                            <button
                              key={def.key}
                              type="button"
                              onClick={() =>
                                updateDock({
                                  widgets: { ...curDock.widgets, [def.key]: !active },
                                })
                              }
                              className="h-7 px-2.5 rounded-full text-[12px] font-medium cursor-pointer border transition-colors"
                              style={{
                                backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-surface)',
                                borderColor: active ? 'var(--accent)' : 'var(--border-hairline)',
                                color: active ? 'var(--accent)' : 'var(--text-secondary)',
                              }}
                            >
                              {def.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}
              </section>
            );
          })()}

          {/* Mobile push */}
          <section>
            <div className="flex items-center gap-1.5 mb-1.5">
              <label
                htmlFor="push-url-input"
                className="text-[13px] font-medium"
                style={{ color: 'var(--text-primary)' }}
              >
                手机锁屏推送
              </label>
              <InfoTip text="可选：安卓装开源 ntfy 填主题链接（如 https://ntfy.sh/口令）；苹果装 Bark 填 Key 链接" />
            </div>
            <input
              id="push-url-input"
              type="url"
              value={pushUrl}
              onChange={(e) => setPushUrl(e.target.value)}
              placeholder="ntfy / Bark 链接（可选）"
              className="fluent-input w-full h-10 px-3 text-[13px]"
            />
          </section>

          {/* Auto expire */}
          <section>
            <div className="flex items-center gap-1.5 mb-2">
              <span className="text-[13px] font-medium" style={{ color: 'var(--text-primary)' }}>
                剪贴板自动清理
              </span>
              <InfoTip text="超过天数自动清理历史记录，置顶内容不会删除" />
            </div>
            <div className="flex flex-wrap gap-2">
              {[3, 7, 14, 30].map((days) => {
                const active = settings.autoExpireDays === days;
                return (
                  <button
                    key={days}
                    type="button"
                    onClick={() => onSaveSettings({ autoExpireDays: days })}
                    className="h-9 px-3.5 rounded-lg text-[13px] font-medium cursor-pointer border transition-colors tabular-nums"
                    style={{
                      backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                      borderColor: active ? 'var(--accent)' : 'var(--border-hairline)',
                      color: active ? 'var(--accent)' : 'var(--text-secondary)',
                    }}
                  >
                    {days} 天
                  </button>
                );
              })}
            </div>
          </section>

          {/* GitHub mirror */}
          <section>
            <div className="flex items-center gap-1.5 mb-1.5">
              <label
                htmlFor="mirror-input"
                className="text-[13px] font-medium"
                style={{ color: 'var(--text-primary)' }}
              >
                GitHub 加速前缀
              </label>
              <InfoTip side="top" text="国内直连 GitHub 慢时使用的下载代理前缀" />
            </div>
            <input
              id="mirror-input"
              type="url"
              value={githubMirror}
              onChange={(e) => setGithubMirror(e.target.value)}
              placeholder="https://gh-proxy.com/"
              className="fluent-input w-full h-10 px-3 text-[13px] tabular-nums"
            />
          </section>
        </div>

        <div className="flex items-center justify-end gap-2 mt-6 pt-4 border-t" style={{ borderColor: 'var(--border-hairline)' }}>
          <button type="button" onClick={onClose} className="fluent-btn fluent-btn-ghost h-9 px-4 text-[13px]">
            取消
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="fluent-btn fluent-btn-primary h-9 px-4 text-[13px]"
          >
            <Check size={15} />
            {saving ? '保存中…' : '保存'}
          </button>
        </div>
      </div>
    </div>
  );
}
