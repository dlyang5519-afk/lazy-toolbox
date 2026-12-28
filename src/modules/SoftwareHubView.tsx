import { useEffect, useState } from 'react';
import {
  Check,
  Download,
  ExternalLink,
  Plus,
  RefreshCw,
  Smartphone,
  Terminal,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import type { AppSettings, SoftwareItem } from '../types';
import {
  applyGithubMirror,
  copyToClipboard,
  formatBytes,
  formatShortDate,
} from '../lib/format';
import { InfoTip } from '../components/InfoTip';

interface SoftwareHubViewProps {
  software: SoftwareItem[];
  settings: AppSettings;
  isOffline?: boolean;
  onToggleMirror: (useMirror: boolean) => Promise<void>;
  onRefreshAll: () => Promise<void>;
  onAddSoftware: (payload: {
    name?: string;
    repo?: string;
    directUrl?: string;
    tag?: string;
    desc?: string;
  }) => Promise<void>;
  onDeleteSoftware: (id: string) => Promise<void>;
  onToast: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

export function SoftwareHubView({
  software,
  settings,
  isOffline = false,
  onToggleMirror,
  onRefreshAll,
  onAddSoftware,
  onDeleteSoftware,
  onToast,
}: SoftwareHubViewProps) {
  const [refreshing, setRefreshing] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [repoInput, setRepoInput] = useState('');
  const [nameInput, setNameInput] = useState('');
  const [tagInput, setTagInput] = useState('');
  const [descInput, setDescInput] = useState('');
  const [adding, setAdding] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    if (isOffline) return;
    const missingAny = software.some((s) => s.type === 'github' && !s.release?.tagName);
    if (!missingAny) return;
    let active = true;
    setRefreshing(true);
    onRefreshAll()
      .catch(() => {})
      .finally(() => {
        if (active) setRefreshing(false);
      });
    return () => {
      active = false;
    };
    // run once when view mounts if cache is incomplete
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOffline]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefreshAll();
      onToast('已检查最新版本', 'success');
    } catch (err) {
      onToast((err as Error).message, 'error');
    } finally {
      setRefreshing(false);
    }
  };

  const handleCopyWinget = async (item: SoftwareItem) => {
    if (!item.wingetId) return;
    const cmd = `winget install ${item.wingetId}`;
    const ok = await copyToClipboard(cmd);
    if (ok) {
      setCopiedId(item.id);
      onToast(`已复制命令：${cmd}`, 'success');
      setTimeout(() => setCopiedId((prev) => (prev === item.id ? null : prev)), 1800);
    }
  };

  const handleAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const raw = repoInput.trim();
    if (!raw) return;
    setAdding(true);
    try {
      const isDirect = /^https?:\/\//i.test(raw) && !raw.includes('github.com/');
      await onAddSoftware({
        name: nameInput.trim() || undefined,
        repo: isDirect ? undefined : raw,
        directUrl: isDirect ? raw : undefined,
        tag: tagInput.trim() || undefined,
        desc: descInput.trim() || undefined,
      });
      setRepoInput('');
      setNameInput('');
      setTagInput('');
      setDescInput('');
      setAddOpen(false);
      onToast('已添加到软件库', 'success');
    } catch (err) {
      onToast((err as Error).message, 'error');
    } finally {
      setAdding(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <h1 className="text-[22px] font-semibold tracking-tight" style={{ color: 'var(--text-primary)' }}>
            开源软件库
          </h1>
          <InfoTip text="自动拉取 GitHub Releases 最新安装包" />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onToggleMirror(!settings.useMirror)}
            className="fluent-btn h-9 px-3 text-[13px] border"
            style={{
              backgroundColor: settings.useMirror ? 'var(--accent-soft)' : 'var(--bg-surface)',
              borderColor: settings.useMirror
                ? 'color-mix(in srgb, var(--accent) 42%, var(--border-hairline))'
                : 'var(--border-hairline)',
              color: settings.useMirror ? 'var(--accent)' : 'var(--text-secondary)',
            }}
            title="开启后下载 GitHub 安装包会走国内加速镜像"
          >
            <Zap size={14} />
            国内加速：{settings.useMirror ? '开' : '关'}
          </button>
          <button
            type="button"
            onClick={handleRefresh}
            disabled={refreshing}
            className="fluent-btn fluent-btn-secondary h-9 px-3 text-[13px]"
          >
            <RefreshCw size={14} className={refreshing ? 'animate-spin' : ''} />
            检查更新
          </button>
          <button
            type="button"
            onClick={() => setAddOpen(true)}
            className="fluent-btn fluent-btn-secondary h-9 px-3.5 text-[13px]"
          >
            <Plus size={15} />
            添加
          </button>
        </div>
      </div>

      {/* Cards Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
        {software.map((item) => {
          const release = item.release;
          const winUrl = release?.winAsset
            ? applyGithubMirror(release.winAsset.url, settings.useMirror, settings.githubMirror)
            : item.directUrl ||
              item.fallbackUrl ||
              release?.htmlUrl ||
              (item.repo ? `https://github.com/${item.repo}/releases` : null);
          const apkUrl = release?.apkAsset
            ? applyGithubMirror(release.apkAsset.url, settings.useMirror, settings.githubMirror)
            : null;
          const hasDirectAsset = Boolean(release?.winAsset);
          const dateLabel = formatShortDate(release?.publishedAt);

          return (
            <article key={item.id} className="fluent-card p-4 flex flex-col justify-between gap-3.5">
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <h2 className="text-[15.5px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                      {item.name}
                    </h2>
                    <span
                      className="px-2 py-0.5 rounded-md text-[11px] font-medium shrink-0"
                      style={{
                        backgroundColor: 'var(--bg-subtle)',
                        color: 'var(--text-secondary)',
                      }}
                    >
                      {item.tag}
                    </span>
                    {release?.tagName && (
                      <span
                        className="px-2 py-0.5 rounded-md text-[11px] font-medium tabular-nums shrink-0"
                        style={{
                          backgroundColor: 'var(--bg-subtle)',
                          color: 'var(--text-muted)',
                        }}
                      >
                        {release.tagName}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-0.5 shrink-0">
                    {item.type === 'github' && item.repo && (
                      <a
                        href={`https://github.com/${item.repo}`}
                        target="_blank"
                        rel="noreferrer"
                        className="fluent-btn fluent-btn-ghost w-7 h-7"
                        title={`打开 GitHub：${item.repo}`}
                        aria-label={`打开 ${item.name} 的 GitHub 页面`}
                      >
                        <ExternalLink size={14} />
                      </a>
                    )}
                    {!item.builtin && (
                      <button
                        type="button"
                        onClick={() => onDeleteSoftware(item.id)}
                        className="fluent-btn fluent-btn-ghost w-7 h-7"
                        title="从列表移除"
                        aria-label={`移除 ${item.name}`}
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                </div>

                <p className="text-[13px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                  {item.desc}
                </p>

                <div className="text-[11.5px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                  {hasDirectAsset && release?.winAsset ? (
                    <>
                      {release.winAsset.name}
                      {release.winAsset.size > 0 ? ` · ${formatBytes(release.winAsset.size)}` : ''}
                      {dateLabel ? ` · ${dateLabel}` : ''}
                    </>
                  ) : item.wingetId ? (
                    '建议通过微软商店或 winget 一键安装'
                  ) : item.type === 'direct' ? (
                    '官网直达下载'
                  ) : release?.error ? (
                    `暂未拉取到版本（${release.error}）`
                  ) : (
                    '正在准备最新版本信息…'
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                {winUrl && (
                  <a
                    href={winUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="fluent-btn fluent-btn-secondary h-9 px-3.5 text-[13px] no-underline flex-1 min-w-[140px]"
                  >
                    <Download size={14} />
                    {hasDirectAsset
                      ? '下载 Windows 版'
                      : item.fallbackUrl
                        ? '前往微软商店'
                        : item.type === 'github'
                          ? '打开 Releases 页'
                          : '前往官网下载'}
                  </a>
                )}
                {apkUrl && (
                  <a
                    href={apkUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="fluent-btn fluent-btn-secondary h-9 px-3 text-[12.5px] no-underline"
                    title={release?.apkAsset?.name}
                  >
                    <Smartphone size={14} />
                    安卓 APK
                  </a>
                )}
                {item.wingetId && (
                  <button
                    type="button"
                    onClick={() => handleCopyWinget(item)}
                    className="fluent-btn fluent-btn-secondary h-9 px-3 text-[12.5px]"
                    title={`复制命令：winget install ${item.wingetId}`}
                  >
                    {copiedId === item.id ? (
                      <Check size={13} style={{ color: 'var(--success)' }} />
                    ) : (
                      <Terminal size={13} />
                    )}
                    {copiedId === item.id ? '已复制' : 'winget'}
                  </button>
                )}
              </div>
            </article>
          );
        })}
      </div>

      {/* Add Software Modal */}
      {addOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/35 backdrop-blur-[2px]"
          onClick={() => setAddOpen(false)}
        >
          <form
            onSubmit={handleAddSubmit}
            role="dialog"
            aria-modal="true"
            aria-label="添加开源软件"
            className="w-full max-w-[420px] fluent-card p-5 animate-soft-in space-y-3.5"
            style={{ boxShadow: 'var(--shadow-modal)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-[16px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                添加开源软件
              </h3>
              <button type="button" onClick={() => setAddOpen(false)} className="fluent-btn fluent-btn-ghost w-8 h-8" aria-label="关闭">
                <X size={16} />
              </button>
            </div>

            <div>
              <label className="block text-[12.5px] font-medium mb-1" style={{ color: 'var(--text-secondary)' }}>
                GitHub 仓库或下载直链
              </label>
              <input
                type="text"
                value={repoInput}
                onChange={(e) => setRepoInput(e.target.value)}
                placeholder="例如：Koimsurai/Arke 或完整 GitHub 链接"
                className="fluent-input w-full h-10 px-3 text-[13px]"
                required
                autoFocus
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[12.5px] font-medium mb-1" style={{ color: 'var(--text-secondary)' }}>
                  名称（可选）
                </label>
                <input
                  type="text"
                  value={nameInput}
                  onChange={(e) => setNameInput(e.target.value)}
                  placeholder="自动取仓库名"
                  className="fluent-input w-full h-9 px-3 text-[13px]"
                />
              </div>
              <div>
                <label className="block text-[12.5px] font-medium mb-1" style={{ color: 'var(--text-secondary)' }}>
                  分类标签（可选）
                </label>
                <input
                  type="text"
                  value={tagInput}
                  onChange={(e) => setTagInput(e.target.value)}
                  placeholder="例如：效率"
                  className="fluent-input w-full h-9 px-3 text-[13px]"
                />
              </div>
            </div>

            <div>
              <label className="block text-[12.5px] font-medium mb-1" style={{ color: 'var(--text-secondary)' }}>
                一句话说明（可选）
              </label>
              <input
                type="text"
                value={descInput}
                onChange={(e) => setDescInput(e.target.value)}
                placeholder="它能帮你省什么事"
                className="fluent-input w-full h-9 px-3 text-[13px]"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button type="button" onClick={() => setAddOpen(false)} className="fluent-btn fluent-btn-ghost h-9 px-4 text-[13px]">
                取消
              </button>
              <button type="submit" disabled={adding} className="fluent-btn fluent-btn-primary h-9 px-4 text-[13px]">
                {adding ? '拉取中…' : '加入软件库'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
