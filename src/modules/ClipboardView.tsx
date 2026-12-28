import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileAudio,
  FileText,
  FolderOpen,
  ImageDown,
  ImagePlus,
  Paperclip,
  Pin,
  RefreshCw,
  Search,
  Send,
  Share2,
  Smartphone,
  Sparkles,
  Trash2,
  WifiOff,
} from 'lucide-react';
import type { ClipItem, ConnectionStatus } from '../types';
import type { OfflineQueuedClip } from '../lib/offlineClipQueue';
import {
  androidBridge,
  canWebShareFiles,
  shareFileViaWebApi,
  type PhoneRecentFile,
} from '../lib/androidBridge';
import {
  copyToClipboard,
  formatBytes,
  formatDaysUntilExpiry,
  formatRelativeTime,
  isPreviewableFile,
} from '../lib/format';
import { smartCleanText } from '../lib/textCleaner';
import { resolveServerUrl } from '../lib/offlineStore';
import { InfoTip } from '../components/InfoTip';

interface ClipboardViewProps {
  clips: ClipItem[];
  pendingQueue: OfflineQueuedClip[];
  autoExpireDays: number;
  connectionStatus: ConnectionStatus;
  onOpenConnect: () => void;
  onAddText: (text: string) => Promise<void>;
  onUploadFiles: (files: File[]) => Promise<void>;
  onUpdateClip: (id: string, payload: { pinned?: boolean; text?: string }) => Promise<void>;
  onDeleteClip: (id: string) => Promise<void>;
  onDeleteQueued: (id: string) => Promise<void>;
  onClearAll: () => Promise<void>;
  onPreview: (clip: ClipItem) => void;
  onSendClipToCompress?: (clip: ClipItem) => Promise<void>;
  onSendClipToMedia?: (clip: ClipItem) => Promise<void>;
  onRefreshClips?: () => void;
  onToast: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

const VIDEO_EXT_RE = /\.(mp4|mkv|mov|webm|avi|flv|m4v|ts|wmv)$/i;

export function ClipboardView({
  clips,
  pendingQueue,
  autoExpireDays,
  connectionStatus,
  onOpenConnect,
  onAddText,
  onUploadFiles,
  onUpdateClip,
  onDeleteClip,
  onDeleteQueued,
  onClearAll,
  onPreview,
  onSendClipToCompress,
  onSendClipToMedia,
  onRefreshClips,
  onToast,
}: ClipboardViewProps) {
  const isOffline = connectionStatus === 'offline';
  const hasNative = androidBridge.isAvailable();
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | 'text' | 'image' | 'file'>('all');
  const [query, setQuery] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [expandedTextIds, setExpandedTextIds] = useState<Record<string, boolean>>({});
  const [panelTab, setPanelTab] = useState<'clips' | 'phoneFiles'>('clips');
  const [phoneFiles, setPhoneFiles] = useState<PhoneRecentFile[]>([]);
  const [phoneFileKind, setPhoneFileKind] = useState<'all' | 'image' | 'doc' | 'apk'>('all');
  const [phoneHasPerm, setPhoneHasPerm] = useState(true);
  const [loadingPhoneFiles, setLoadingPhoneFiles] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const loadPhoneFiles = useCallback(
    async (kind = phoneFileKind) => {
      if (!hasNative) return;
      setLoadingPhoneFiles(true);
      try {
        const res = await androidBridge.listRecentPhoneFiles(45, kind);
        setPhoneHasPerm(Boolean(res.hasPermission));
        setPhoneFiles(res.files || []);
      } finally {
        setLoadingPhoneFiles(false);
      }
    },
    [hasNative, phoneFileKind]
  );

  useEffect(() => {
    if (hasNative && panelTab === 'phoneFiles') {
      loadPhoneFiles(phoneFileKind);
    }
  }, [hasNative, panelTab, phoneFileKind, loadPhoneFiles]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = clips.filter((c) => {
      if (filter !== 'all' && c.kind !== filter) return false;
      if (!q) return true;
      return (
        (c.text || '').toLowerCase().includes(q) ||
        (c.fileName || '').toLowerCase().includes(q)
      );
    });
    return [...list].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return b.createdAt - a.createdAt;
    });
  }, [clips, filter, query]);

  const handleSend = async () => {
    const text = draft.trim();
    if (!text) return;
    setSending(true);
    try {
      await onAddText(text);
      setDraft('');
    } finally {
      setSending(false);
    }
  };

  const handleCleanDraft = () => {
    if (!draft.trim()) return;
    const res = smartCleanText(draft);
    if (res.changed) {
      setDraft(res.text);
      onToast(res.mode === 'link' ? '已去掉多余文案和追踪尾巴' : '已整理断行和空格', 'success');
    } else {
      onToast('这段内容已经很干净了', 'info');
    }
  };

  const handleCleanItem = async (clip: ClipItem) => {
    const res = smartCleanText(clip.text);
    if (!res.changed) {
      onToast('这条内容已经很干净了', 'info');
      return;
    }
    await onUpdateClip(clip.id, { text: res.text });
    onToast(res.mode === 'link' ? '已洗成纯净链接' : '已整理段落格式', 'success');
  };

  const handleCopy = async (clip: ClipItem) => {
    const ok = await copyToClipboard(clip.text);
    if (ok) {
      setCopiedId(clip.id);
      setTimeout(() => setCopiedId((prev) => (prev === clip.id ? null : prev)), 1600);
    } else {
      onToast('复制失败，请长按手动选择', 'error');
    }
  };

  const handlePushPhoneClipboard = async () => {
    const res = await androidBridge.pushCurrentClipboard(false);
    if (res.ok) {
      onRefreshClips?.();
      onToast(res.kind === 'image' ? '手机剪贴板图片已发到电脑' : '已发到电脑，直接 Ctrl+V', 'success');
    } else if (res.empty) {
      onToast('手机剪贴板是空的', 'info');
    } else {
      onToast(res.error || '同步失败，请确认已连电脑', 'error');
    }
  };

  const handleSaveGallery = async (clip: ClipItem, url: string) => {
    setBusyId(clip.id);
    try {
      await androidBridge.saveImageToGallery(url, clip.fileName || 'image.jpg', clip.mimeType);
      onToast('已存进手机相册（切微信就能发）', 'success');
    } catch (err) {
      onToast((err as Error).message, 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleOpenSystem = async (clip: ClipItem, url: string) => {
    setBusyId(clip.id);
    try {
      await androidBridge.openFileWithSystem(url, clip.fileName || 'file', clip.mimeType);
    } catch (err) {
      onToast((err as Error).message, 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleShareFile = async (clip: ClipItem, url: string) => {
    setBusyId(clip.id);
    try {
      if (hasNative) {
        await androidBridge.shareFileToApps(url, clip.fileName || 'file', clip.mimeType);
      } else {
        const ok = await shareFileViaWebApi(url, clip.fileName || 'file', clip.mimeType);
        if (!ok) onToast('当前浏览器不支持直转发，请点下载', 'info');
      }
    } catch (err) {
      onToast((err as Error).message, 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    setUploading(true);
    try {
      await onUploadFiles(files);
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  };

  const handleComposerPaste = async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData?.items || []);
    const fileItems = items.filter((it) => it.kind === 'file');
    if (fileItems.length === 0) return;
    e.preventDefault();
    const files = fileItems.map((it) => it.getAsFile()).filter((f): f is File => Boolean(f));
    if (files.length > 0) {
      setUploading(true);
      try {
        await onUploadFiles(files);
      } finally {
        setUploading(false);
      }
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h1 className="text-[22px] font-semibold tracking-tight" style={{ color: 'var(--text-primary)' }}>
            剪贴板中转
          </h1>
          <InfoTip text={`电脑 Ctrl+C 自动同步到手机剪贴板；手机可下拉快捷开关「传剪贴板」或系统分享「发到电脑」。${autoExpireDays} 天自动清理（置顶除外）。`} />
        </div>
        {clips.some((c) => !c.pinned) && (
          <button
            type="button"
            onClick={() => {
              if (window.confirm('清空所有未置顶的内容？（置顶条目会保留）')) onClearAll();
            }}
            className="fluent-btn fluent-btn-ghost h-8 px-2.5 text-[12.5px]"
          >
            <Trash2 size={14} />
            清空非置顶
          </button>
        )}
      </div>

      {isOffline && (
        <div
          className="fluent-card px-3.5 py-2.5 flex items-center justify-between gap-3"
          style={{ backgroundColor: 'var(--warn-soft)', borderColor: 'transparent' }}
        >
          <div className="flex items-center gap-2 text-[12.5px] min-w-0" style={{ color: 'var(--warn)' }}>
            <WifiOff size={15} className="shrink-0" />
            <span className="truncate">电脑当前离线 · 你发的内容会先暂存，开机自动同步</span>
          </div>
          <button
            type="button"
            onClick={onOpenConnect}
            className="text-[12.5px] font-semibold cursor-pointer hover:underline shrink-0"
            style={{ color: 'var(--warn)' }}
          >
            重连电脑
          </button>
        </div>
      )}

      {/* Android native sub-tabs: Clips vs Recent Phone Files */}
      {hasNative && (
        <div
          className="inline-flex p-1 rounded-xl gap-1"
          style={{ backgroundColor: 'var(--bg-subtle)' }}
        >
          {([
            { id: 'clips', label: '中转记录' },
            { id: 'phoneFiles', label: '手机最近文件' },
          ] as const).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setPanelTab(t.id)}
              className="h-8 px-4 rounded-lg text-[13px] font-medium cursor-pointer transition-colors"
              style={{
                backgroundColor: panelTab === t.id ? 'var(--bg-surface)' : 'transparent',
                color: panelTab === t.id ? 'var(--text-primary)' : 'var(--text-secondary)',
                boxShadow: panelTab === t.id ? 'var(--shadow-card)' : 'none',
              }}
            >
              {t.label}
            </button>
          ))}
        </div>
      )}

      {hasNative && panelTab === 'phoneFiles' && (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5">
              {([
                { id: 'all', label: '全部' },
                { id: 'image', label: '图片' },
                { id: 'doc', label: '文档' },
                { id: 'apk', label: '安装包' },
              ] as const).map((chip) => (
                <button
                  key={chip.id}
                  type="button"
                  onClick={() => setPhoneFileKind(chip.id)}
                  className="h-8 px-3 rounded-full text-[12.5px] font-medium cursor-pointer border transition-colors"
                  style={{
                    backgroundColor: phoneFileKind === chip.id ? 'var(--accent-soft)' : 'var(--bg-surface)',
                    borderColor: phoneFileKind === chip.id ? 'var(--accent)' : 'var(--border-hairline)',
                    color: phoneFileKind === chip.id ? 'var(--accent)' : 'var(--text-secondary)',
                  }}
                >
                  {chip.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => loadPhoneFiles(phoneFileKind)}
              disabled={loadingPhoneFiles}
              className="fluent-btn fluent-btn-secondary h-8 px-3 text-[12.5px]"
            >
              <RefreshCw size={13} className={loadingPhoneFiles ? 'animate-spin' : ''} />
              刷新
            </button>
          </div>

          <label className="fluent-btn fluent-btn-secondary cursor-pointer text-[13px]">
            从系统文件选择器发送文档或安装包
            <input type="file" multiple className="hidden" onChange={handleFileChange} />
          </label>
          {!phoneHasPerm && (
            <div
              className="fluent-card p-3.5 flex items-center justify-between gap-3"
              style={{ backgroundColor: 'var(--warn-soft)', borderColor: 'transparent' }}
            >
              <span className="text-[13px]" style={{ color: 'var(--warn)' }}>
                授权后可列出最近的照片和视频。其他文件可从上方选择。
              </span>
              <button
                type="button"
                onClick={async () => {
                  await androidBridge.requestStoragePermission();
                  setTimeout(() => loadPhoneFiles(phoneFileKind), 600);
                }}
                className="fluent-btn fluent-btn-primary h-8 px-3 text-[12.5px] shrink-0"
              >
                去授权
              </button>
            </div>
          )}

          {phoneFiles.length === 0 ? (
            <div className="fluent-card p-8 text-center text-[13px]" style={{ color: 'var(--text-muted)' }}>
              {loadingPhoneFiles ? '正在整理最近文件…' : '暂无最近文件'}
            </div>
          ) : (
            <div className="space-y-2">
              {phoneFiles.map((pf) => (
                <div key={pf.uri} className="fluent-card p-3 flex items-center gap-3">
                  <div
                    className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0"
                    style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--accent)' }}
                  >
                    {pf.kind === 'image' ? <ImagePlus size={16} /> : pf.kind === 'doc' ? <FileText size={16} /> : <Paperclip size={16} />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-[13.5px] font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                      {pf.name}
                    </div>
                    <div className="text-[11.5px] mt-0.5 flex items-center gap-2 tabular-nums" style={{ color: 'var(--text-muted)' }}>
                      <span
                        className="px-1.5 py-0.5 rounded leading-none"
                        style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
                      >
                        {pf.bucket}
                      </span>
                      <span>{formatBytes(pf.size)}</span>
                      <span>{formatRelativeTime(pf.modifiedAt)}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      disabled={busyId === pf.uri || isOffline}
                      onClick={async () => {
                        setBusyId(pf.uri);
                        try {
                          await androidBridge.sendPhoneFileToPc(pf);
                          onRefreshClips?.();
                          onToast('已发到电脑中转站', 'success');
                        } catch (err) {
                          onToast((err as Error).message, 'error');
                        } finally {
                          setBusyId(null);
                        }
                      }}
                      className="fluent-btn fluent-btn-primary h-8 px-2.5 text-[12px]"
                    >
                      <Send size={12} />
                      发电脑
                    </button>
                    <button
                      type="button"
                      onClick={() => androidBridge.openPhoneFile(pf.uri, pf.mimeType).catch(() => onToast('无法打开', 'error'))}
                      className="fluent-btn fluent-btn-ghost w-8 h-8"
                      title="打开"
                    >
                      <ExternalLink size={14} />
                    </button>
                    <button
                      type="button"
                      onClick={() => androidBridge.sharePhoneFile(pf.uri, pf.mimeType).catch(() => onToast('转发失败', 'error'))}
                      className="fluent-btn fluent-btn-ghost w-8 h-8"
                      title="转发"
                    >
                      <Share2 size={14} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {(!hasNative || panelTab === 'clips') && (
        <>
      {/* Composer */}
      <div className="fluent-card p-3 space-y-2.5">
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onPaste={handleComposerPaste}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
              e.preventDefault();
              handleSend();
            }
          }}
          rows={3}
          placeholder="粘贴文字、链接或截图…"
          className="w-full resize-none bg-transparent border-0 text-[14px] leading-relaxed focus:outline-none"
          style={{ color: 'var(--text-primary)' }}
        />

        <div
          className="pt-2.5 border-t flex flex-wrap items-center justify-between gap-2"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <input ref={fileInputRef} type="file" multiple className="hidden" onChange={handleFileChange} />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading}
              className="fluent-btn fluent-btn-secondary h-9 px-3 text-[13px]"
            >
              <Paperclip size={15} />
              {uploading ? '处理中…' : '传图 / 文件'}
            </button>
            {hasNative && !isOffline && (
              <button
                type="button"
                onClick={handlePushPhoneClipboard}
                className="fluent-btn fluent-btn-secondary h-9 px-3 text-[13px]"
              >
                <Smartphone size={14} />
                传手机剪贴板
              </button>
            )}
            <button
              type="button"
              onClick={handleCleanDraft}
              disabled={!draft.trim()}
              className="fluent-btn fluent-btn-ghost h-9 px-2.5 text-[13px]"
            >
              <Sparkles size={14} />
              洗干净
            </button>
          </div>
          <button
            type="button"
            onClick={handleSend}
            disabled={sending || !draft.trim()}
            className="fluent-btn fluent-btn-primary h-9 px-4 text-[13px]"
          >
            <Send size={14} />
            {sending ? '发送中…' : isOffline ? '先暂存' : '发送'}
          </button>
        </div>
      </div>

      {/* Offline Pending Queue */}
      {pendingQueue.length > 0 && (
        <div className="space-y-2">
          {pendingQueue.map((item) => (
            <div
              key={item.id}
              className="fluent-card p-3 flex items-center justify-between gap-3"
              style={{ borderColor: 'var(--warn)', backgroundColor: 'var(--warn-soft)' }}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <Clock size={15} style={{ color: 'var(--warn)' }} className="shrink-0" />
                <div className="min-w-0">
                  <div className="text-[13px] font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                    {item.kind === 'text' ? item.text : item.fileName}
                  </div>
                  <div className="text-[11px]" style={{ color: 'var(--warn)' }}>
                    待同步 · 电脑开机自动送达
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onDeleteQueued(item.id)}
                className="fluent-btn fluent-btn-ghost w-8 h-8 shrink-0"
                aria-label="取消暂存"
              >
                <Trash2 size={14} />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Search & Filter */}
      <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
        <div className="relative flex-1">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: 'var(--text-muted)' }} />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索文字或文件名…"
            className="fluent-input w-full h-9 pl-9 pr-3 text-[13px]"
          />
        </div>
        <div className="flex items-center gap-1 overflow-x-auto">
          {(
            [
              { id: 'all', label: '全部' },
              { id: 'text', label: '文字' },
              { id: 'image', label: '图片' },
              { id: 'file', label: '文件' },
            ] as const
          ).map((f) => {
            const active = filter === f.id;
            return (
              <button
                key={f.id}
                type="button"
                onClick={() => setFilter(f.id)}
                className="h-9 px-3 rounded-lg text-[13px] font-medium cursor-pointer transition-colors shrink-0 border"
                style={{
                  backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-surface)',
                  borderColor: active ? 'var(--accent)' : 'var(--border-hairline)',
                  color: active ? 'var(--accent)' : 'var(--text-secondary)',
                }}
              >
                {f.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Feed */}
      {filtered.length === 0 ? (
        <div className="fluent-card py-14 px-6 text-center">
          <div className="text-[14px] font-medium" style={{ color: 'var(--text-secondary)' }}>
            {clips.length === 0 ? '中转站还是空的' : '没有匹配的内容'}
          </div>
        </div>
      ) : (
        <div className="space-y-2.5">
          {filtered.map((clip) => {
            const isCopied = copiedId === clip.id;
            const fileUrl = clip.storedName
              ? resolveServerUrl(`/uploads/${encodeURIComponent(clip.storedName)}`)
              : '';
            const previewKind =
              clip.kind === 'file' ? isPreviewableFile(clip.fileName, clip.mimeType) : 'none';
            const isVideo =
              clip.kind === 'file' &&
              (clip.mimeType?.startsWith('video/') || VIDEO_EXT_RE.test(clip.fileName || ''));
            const isPureUrl = clip.kind === 'text' && /^https?:\/\/\S+$/i.test(clip.text.trim());
            const busy = busyId === clip.id;

            return (
              <article
                key={clip.id}
                className="fluent-card p-3.5 sm:p-4 transition-colors"
                style={{ borderColor: clip.pinned ? 'var(--accent)' : undefined }}
              >
                <div className="flex items-center justify-between gap-2 mb-2">
                  <div className="flex items-center gap-2 text-[12px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                    {clip.pinned && (
                      <span
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium"
                        style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
                      >
                        <Pin size={10} />置顶
                      </span>
                    )}
                    <span>{formatRelativeTime(clip.createdAt)}</span>
                    {!clip.pinned && clip.expiresAt - Date.now() < 48 * 3600e3 && (
                      <>
                        <span>·</span>
                        <span style={{ color: 'var(--warn)' }}>{formatDaysUntilExpiry(clip.expiresAt)}</span>
                      </>
                    )}
                  </div>
                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => onUpdateClip(clip.id, { pinned: !clip.pinned })}
                      className="fluent-btn fluent-btn-ghost w-8 h-8"
                      style={{ color: clip.pinned ? 'var(--accent)' : undefined }}
                      aria-label={clip.pinned ? '取消置顶' : '置顶'}
                      title={clip.pinned ? '取消置顶' : '置顶'}
                    >
                      <Pin size={14} />
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteClip(clip.id)}
                      className="fluent-btn fluent-btn-ghost w-8 h-8"
                      aria-label="删除"
                      title="删除"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>

                {clip.kind === 'text' && (() => {
                  const isLong = clip.text.length > 260 || clip.text.split('\n').length > 6;
                  const isExpanded = Boolean(expandedTextIds[clip.id]);
                  return (
                    <div>
                      <div
                        className={`text-[14px] leading-relaxed whitespace-pre-wrap break-words select-text ${isLong && !isExpanded ? 'line-clamp-6' : ''}`}
                        style={{ color: 'var(--text-primary)' }}
                      >
                        {clip.text}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 mt-3">
                        <button type="button" onClick={() => handleCopy(clip)} className="fluent-btn fluent-btn-secondary h-8 px-3 text-[12.5px]">
                          {isCopied ? <><Check size={13} style={{ color: 'var(--success)' }} />已复制</> : <><Copy size={13} />复制</>}
                        </button>
                        <button type="button" onClick={() => handleCleanItem(clip)} className="fluent-btn fluent-btn-ghost h-8 px-2.5 text-[12.5px]">
                          <Sparkles size={13} />洗干净
                        </button>
                        {isLong && (
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedTextIds((prev) => ({ ...prev, [clip.id]: !prev[clip.id] }))
                            }
                            className="fluent-btn fluent-btn-ghost h-8 px-2.5 text-[12.5px]"
                          >
                            {isExpanded ? '收起' : `展开全部 (${clip.text.length}字)`}
                          </button>
                        )}
                        {isPureUrl && (
                          <a href={clip.text.trim()} target="_blank" rel="noreferrer" className="fluent-btn fluent-btn-ghost h-8 px-2.5 text-[12.5px] no-underline">
                            <ExternalLink size={13} />打开
                          </a>
                        )}
                      </div>
                    </div>
                  );
                })()}

                {clip.kind === 'image' && (
                  <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                    <button
                      type="button"
                      onClick={() => onPreview(clip)}
                      className="rounded-lg overflow-hidden border cursor-pointer shrink-0 w-full sm:w-44 h-36 sm:h-28 flex items-center justify-center"
                      style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
                    >
                      <img crossOrigin="anonymous" src={fileUrl} alt={clip.fileName || '图片'} className="w-full h-full object-cover" loading="lazy" />
                    </button>
                    <div className="flex-1 min-w-0 space-y-2">
                      <div className="text-[13.5px] font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                        {clip.fileName || '图片'}
                      </div>
                      <div className="text-[12px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                        {formatBytes(clip.size)}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {hasNative ? (
                          <>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleSaveGallery(clip, fileUrl)}
                              className="fluent-btn fluent-btn-primary h-8 px-3 text-[12.5px]"
                            >
                              <ImagePlus size={13} />存进相册
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleShareFile(clip, fileUrl)}
                              className="fluent-btn fluent-btn-secondary h-8 px-3 text-[12.5px]"
                            >
                              <Share2 size={13} />转发
                            </button>
                          </>
                        ) : (
                          <>
                            <button type="button" onClick={() => onPreview(clip)} className="fluent-btn fluent-btn-secondary h-8 px-3 text-[12.5px]">
                              <Eye size={13} />查看大图
                            </button>
                            <a href={`${fileUrl}?download=1`} download={clip.fileName || undefined} className="fluent-btn fluent-btn-ghost h-8 px-2.5 text-[12.5px] no-underline">
                              <Download size={13} />保存原图
                            </a>
                            {canWebShareFiles() && (
                              <button type="button" disabled={busy} onClick={() => handleShareFile(clip, fileUrl)} className="fluent-btn fluent-btn-ghost h-8 px-2.5 text-[12.5px]">
                                <Share2 size={13} />分享
                              </button>
                            )}
                          </>
                        )}
                        {onSendClipToCompress && (
                          <button type="button" onClick={() => onSendClipToCompress(clip)} className="fluent-btn fluent-btn-ghost h-8 px-2.5 text-[12.5px]">
                            <ImageDown size={13} />压图
                          </button>
                        )}
                        {window.lazyDesktop?.pinClipboardImage && (
                          <button
                            type="button"
                            onClick={() => window.lazyDesktop?.pinClipboardImage?.(clip.id)}
                            className="fluent-btn fluent-btn-ghost h-8 px-2.5 text-[12.5px]"
                          >
                            <Pin size={13} />贴屏
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {clip.kind === 'file' && (
                  <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                    <div className="w-11 h-11 rounded-xl shrink-0 flex items-center justify-center" style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--accent)' }}>
                      <FileText size={20} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="text-[14px] font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                        {clip.fileName || '未命名文件'}
                      </div>
                      <div className="text-[12px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                        {formatBytes(clip.size)}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {previewKind !== 'none' && (
                        <button type="button" onClick={() => onPreview(clip)} className="fluent-btn fluent-btn-secondary h-8 px-3 text-[12.5px]">
                          <Eye size={13} />网页直看
                        </button>
                      )}
                      {hasNative ? (
                        <>
                          <button type="button" disabled={busy} onClick={() => handleOpenSystem(clip, fileUrl)} className="fluent-btn fluent-btn-primary h-8 px-3 text-[12.5px]">
                            <FolderOpen size={13} />直接打开
                          </button>
                          <button type="button" disabled={busy} onClick={() => handleShareFile(clip, fileUrl)} className="fluent-btn fluent-btn-ghost h-8 px-2.5 text-[12.5px]">
                            <Share2 size={13} />转发
                          </button>
                        </>
                      ) : (
                        <a href={`${fileUrl}?download=1`} download={clip.fileName || undefined} className="fluent-btn fluent-btn-ghost h-8 px-2.5 text-[12.5px] no-underline">
                          <Download size={13} />下载
                        </a>
                      )}
                      {isVideo && onSendClipToMedia && (
                        <button type="button" onClick={() => onSendClipToMedia(clip)} className="fluent-btn fluent-btn-ghost h-8 px-2.5 text-[12.5px]">
                          <FileAudio size={13} />去处理
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
        </>
      )}
    </div>
  );
}
