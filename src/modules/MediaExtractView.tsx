import { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Download,
  FileAudio,
  Film,
  Loader2,
  Send,
  Smile,
  Trash2,
  Upload,
} from 'lucide-react';
import { api } from '../api';
import { getServerOrigin } from '../lib/offlineStore';
import { extractAudioInBrowser } from '../lib/audioExtract';
import { formatBytes } from '../lib/format';
import { InfoTip } from '../components/InfoTip';

type AudioFormat = 'mp3' | 'm4a' | 'wav';
type AudioQuality = 'standard' | 'high';
type VideoPreset = 'wechat' | 'half' | 'remux';

interface MediaEntry {
  id: string;
  sourceName: string;
  sourceSize: number;
  status: 'processing' | 'done' | 'error';
  kind: 'audio' | 'video' | 'gif';
  fileName?: string;
  format?: string;
  size?: number;
  mediaUrl?: string;
  downloadUrl?: string;
  serverMediaId?: string;
  localFile?: File;
  localPreviewUrl?: string;
  error?: string;
  sentToRelay?: boolean;
  sending?: boolean;
}

interface MediaExtractViewProps {
  incomingFiles: File[];
  isOffline?: boolean;
  onConsumedIncoming: () => void;
  onSendToClipboard: (file: File) => Promise<void>;
  onClipCreated?: () => void;
  onToast: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

const MEDIA_EXT_RE = /\.(mp4|mkv|mov|webm|avi|flv|m4v|ts|wmv|mp3|m4a|wav|aac|flac|ogg|opus)$/i;

export function MediaExtractView({
  incomingFiles,
  isOffline = false,
  onConsumedIncoming,
  onSendToClipboard,
  onClipCreated,
  onToast,
}: MediaExtractViewProps) {
  const [tab, setTab] = useState<'audio' | 'video' | 'gif'>('audio');
  const [format, setFormat] = useState<AudioFormat>('mp3');
  const [quality, setQuality] = useState<AudioQuality>('standard');
  const [videoPreset, setVideoPreset] = useState<VideoPreset>('wechat');
  const [muteVideo, setMuteVideo] = useState(false);

  const [gifFile, setGifFile] = useState<File | null>(null);
  const [gifVideoUrl, setGifVideoUrl] = useState('');
  const [gifDurationMax, setGifDurationMax] = useState(30);
  const [gifStart, setGifStart] = useState(0);
  const [gifLength, setGifLength] = useState(5);

  const [ffmpegAvailable, setFfmpegAvailable] = useState<boolean | null>(null);
  const [entries, setEntries] = useState<MediaEntry[]>([]);
  const [isDragging, setIsDragging] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);
  const gifInputRef = useRef<HTMLInputElement>(null);
  const blobUrlsRef = useRef<string[]>([]);

  useEffect(() => {
    if (isOffline) {
      setFfmpegAvailable(false);
      return;
    }
    let cancelled = false;
    api
      .mediaCapabilities()
      .then((cap) => {
        if (!cancelled) setFfmpegAvailable(Boolean(cap.ffmpegAvailable));
      })
      .catch(() => {
        if (!cancelled) setFfmpegAvailable(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isOffline]);

  const useServerFfmpeg = !isOffline && ffmpegAvailable === true;

  useEffect(() => {
    return () => {
      for (const u of blobUrlsRef.current) URL.revokeObjectURL(u);
    };
  }, []);

  const processAudioFiles = async (files: File[]) => {
    const valid = files.filter(
      (f) => f.type.startsWith('video/') || f.type.startsWith('audio/') || MEDIA_EXT_RE.test(f.name)
    );
    if (valid.length === 0) {
      onToast('请选择视频或音频文件', 'info');
      return;
    }
    const activeFormat: AudioFormat = useServerFfmpeg ? format : 'wav';
    const newItems: MediaEntry[] = valid.map((file, idx) => ({
      id: `${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
      sourceName: file.name,
      sourceSize: file.size,
      status: 'processing',
      kind: 'audio',
    }));
    setEntries((prev) => [...newItems, ...prev]);

    for (let i = 0; i < valid.length; i++) {
      const file = valid[i];
      const item = newItems[i];
      try {
        if (useServerFfmpeg) {
          const result = await api.extractAudio(file, activeFormat, quality);
          const streamUrl = `${getServerOrigin()}${result.downloadUrl}`;
          setEntries((prev) =>
            prev.map((e) =>
              e.id === item.id
                ? {
                    ...e,
                    status: 'done',
                    fileName: result.fileName,
                    format: result.format,
                    size: result.size,
                    mediaUrl: streamUrl,
                    downloadUrl: `${streamUrl}?download=1`,
                    serverMediaId: result.id,
                  }
                : e
            )
          );
        } else {
          const result = await extractAudioInBrowser(file);
          blobUrlsRef.current.push(result.previewUrl);
          setEntries((prev) =>
            prev.map((e) =>
              e.id === item.id
                ? {
                    ...e,
                    status: 'done',
                    fileName: result.file.name,
                    format: 'wav',
                    size: result.size,
                    mediaUrl: result.previewUrl,
                    downloadUrl: result.previewUrl,
                    localFile: result.file,
                    localPreviewUrl: result.previewUrl,
                  }
                : e
            )
          );
        }
      } catch (err) {
        setEntries((prev) =>
          prev.map((e) =>
            e.id === item.id ? { ...e, status: 'error', error: (err as Error).message || '提取失败' } : e
          )
        );
      }
    }
  };

  const processVideoCompress = async (files: File[]) => {
    if (!useServerFfmpeg) {
      onToast('视频瘦身需要连接电脑端（本地 FFmpeg）', 'info');
      return;
    }
    const valid = files.filter((f) => f.type.startsWith('video/') || MEDIA_EXT_RE.test(f.name));
    if (valid.length === 0) return;

    const newItems: MediaEntry[] = valid.map((file, idx) => ({
      id: `${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
      sourceName: file.name,
      sourceSize: file.size,
      status: 'processing',
      kind: 'video',
    }));
    setEntries((prev) => [...newItems, ...prev]);

    for (let i = 0; i < valid.length; i++) {
      const file = valid[i];
      const item = newItems[i];
      try {
        const result = await api.compressVideo(file, videoPreset, muteVideo);
        const streamUrl = `${getServerOrigin()}${result.downloadUrl}`;
        setEntries((prev) =>
          prev.map((e) =>
            e.id === item.id
              ? {
                  ...e,
                  status: 'done',
                  fileName: result.fileName,
                  format: 'mp4',
                  size: result.size,
                  mediaUrl: streamUrl,
                  downloadUrl: `${streamUrl}?download=1`,
                  serverMediaId: result.id,
                }
              : e
          )
        );
      } catch (err) {
        setEntries((prev) =>
          prev.map((e) =>
            e.id === item.id ? { ...e, status: 'error', error: (err as Error).message || '处理失败' } : e
          )
        );
      }
    }
  };

  const handleSelectGifVideo = (file: File) => {
    if (gifVideoUrl) URL.revokeObjectURL(gifVideoUrl);
    const url = URL.createObjectURL(file);
    blobUrlsRef.current.push(url);
    setGifFile(file);
    setGifVideoUrl(url);
    setGifStart(0);
    setGifLength(5);
  };

  const handleMakeGif = async (preset: 'sticker' | 'hd') => {
    if (!gifFile) return;
    if (!useServerFfmpeg) {
      onToast('做动图表情包需要连接电脑端（本地 FFmpeg）', 'info');
      return;
    }
    const id = `${Date.now()}_gif_${Math.random().toString(36).slice(2, 5)}`;
    setEntries((prev) => [
      { id, sourceName: gifFile.name, sourceSize: gifFile.size, status: 'processing', kind: 'gif' },
      ...prev,
    ]);
    try {
      const result = await api.createGif(gifFile, gifStart, gifLength, preset);
      const streamUrl = `${getServerOrigin()}${result.downloadUrl}`;
      setEntries((prev) =>
        prev.map((e) =>
          e.id === id
            ? {
                ...e,
                status: 'done',
                fileName: result.fileName,
                format: 'gif',
                size: result.size,
                mediaUrl: streamUrl,
                downloadUrl: `${streamUrl}?download=1`,
                serverMediaId: result.id,
              }
            : e
        )
      );
      onToast(preset === 'sticker' ? '表情包已生成（发到中转站手机长按保存）' : '高清动图已生成', 'success');
    } catch (err) {
      setEntries((prev) =>
        prev.map((e) =>
          e.id === id ? { ...e, status: 'error', error: (err as Error).message || '生成失败' } : e
        )
      );
    }
  };

  useEffect(() => {
    if (incomingFiles.length > 0) {
      if (tab === 'video') processVideoCompress(incomingFiles);
      else if (tab === 'gif') handleSelectGifVideo(incomingFiles[0]);
      else processAudioFiles(incomingFiles);
      onConsumedIncoming();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incomingFiles]);

  const handleSendRelay = async (entry: MediaEntry) => {
    if (entry.sending || entry.sentToRelay) return;
    if (isOffline) {
      onToast('电脑离线，暂无法发到中转站', 'info');
      return;
    }
    setEntries((prev) => prev.map((e) => (e.id === entry.id ? { ...e, sending: true } : e)));
    try {
      if (entry.serverMediaId) {
        await api.sendMediaToClip(entry.serverMediaId);
        onClipCreated?.();
        onToast('已发到中转站', 'success');
      } else if (entry.localFile) {
        await onSendToClipboard(entry.localFile);
      }
      setEntries((prev) =>
        prev.map((e) => (e.id === entry.id ? { ...e, sending: false, sentToRelay: true } : e))
      );
    } catch (err) {
      setEntries((prev) => prev.map((e) => (e.id === entry.id ? { ...e, sending: false } : e)));
      onToast((err as Error).message || '发送失败', 'error');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h1 className="text-[22px] font-semibold tracking-tight" style={{ color: 'var(--text-primary)' }}>
            音视频工坊
          </h1>
          <InfoTip text="复用本机 FFmpeg 零会员免费处理；离线时提取音频自动回退浏览器 WAV" />
          <span
            className="inline-flex items-center text-[11.5px] font-medium px-2 py-0.5 rounded-full"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            {useServerFfmpeg && (
              <span
                aria-hidden="true"
                className="inline-block w-1.5 h-1.5 rounded-full mr-1.5 align-middle"
                style={{ backgroundColor: 'var(--success)' }}
              />
            )}
            {useServerFfmpeg ? '本地 FFmpeg' : '离线/轻模式'}
          </span>
        </div>
        <div className="inline-flex p-1 rounded-xl" style={{ backgroundColor: 'var(--bg-subtle)' }}>
          {(
            [
              { id: 'audio', label: '提音频' },
              { id: 'video', label: '压视频' },
              { id: 'gif', label: '做表情包' },
            ] as const
          ).map((t) => {
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className="h-8 px-3 rounded-lg text-[12.5px] font-medium cursor-pointer transition-colors"
                style={{
                  backgroundColor: active ? 'var(--bg-surface)' : 'transparent',
                  color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                  boxShadow: active ? 'var(--shadow-card)' : 'none',
                }}
              >
                {t.label}
              </button>
            );
          })}
        </div>
      </div>

      {tab === 'audio' && (
        <div className="fluent-card p-4 space-y-3">
          <div className="flex flex-wrap gap-2">
            {(
              [
                { id: 'mp3', label: 'MP3 (通用)' },
                { id: 'm4a', label: 'M4A (省体积)' },
                { id: 'wav', label: 'WAV (无损)' },
              ] as const
            ).map((opt) => {
              const disabled = !useServerFfmpeg && opt.id !== 'wav';
              const active = (useServerFfmpeg ? format : 'wav') === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={disabled}
                  onClick={() => setFormat(opt.id)}
                  className="h-9 px-3.5 rounded-lg text-[13px] font-medium border transition-colors"
                  style={{
                    backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                    borderColor: active ? 'var(--accent)' : 'var(--border-hairline)',
                    color: active ? 'var(--accent)' : 'var(--text-secondary)',
                    opacity: disabled ? 0.45 : 1,
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
            {useServerFfmpeg && format !== 'wav' && (
              <div className="flex items-center gap-1.5 ml-auto">
                {(
                  [
                    { id: 'standard', label: '192k' },
                    { id: 'high', label: '320k' },
                  ] as const
                ).map((q) => (
                  <button
                    key={q.id}
                    type="button"
                    onClick={() => setQuality(q.id)}
                    className="h-8 px-2.5 rounded-lg text-[12px] font-medium border cursor-pointer"
                    style={{
                      backgroundColor: quality === q.id ? 'var(--accent-soft)' : 'transparent',
                      borderColor: quality === q.id ? 'var(--accent)' : 'var(--border-hairline)',
                      color: quality === q.id ? 'var(--accent)' : 'var(--text-secondary)',
                    }}
                  >
                    {q.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'video' && (
        <div className="fluent-card p-4 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                { id: 'wechat', label: '微信直发 ≤25MB' },
                { id: 'half', label: '高清省一半 (1080p)' },
                { id: 'remux', label: '秒转通用 MP4' },
              ] as const
            ).map((p) => {
              const active = videoPreset === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setVideoPreset(p.id)}
                  className="h-9 px-3.5 rounded-lg text-[13px] font-medium border cursor-pointer transition-colors"
                  style={{
                    backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                    borderColor: active ? 'var(--accent)' : 'var(--border-hairline)',
                    color: active ? 'var(--accent)' : 'var(--text-secondary)',
                  }}
                >
                  {p.label}
                </button>
              );
            })}
            <label className="ml-auto flex items-center gap-1.5 text-[12.5px] cursor-pointer" style={{ color: 'var(--text-secondary)' }}>
              <input type="checkbox" checked={muteVideo} onChange={(e) => setMuteVideo(e.target.checked)} className="accent-[var(--accent)]" />
              顺手静音
            </label>
          </div>
        </div>
      )}

      {tab !== 'gif' ? (
        <div
          role="button"
          tabIndex={0}
          onClick={() => inputRef.current?.click()}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); inputRef.current?.click(); }
          }}
          onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setIsDragging(false);
            const files = Array.from(e.dataTransfer.files || []);
            if (files.length > 0) {
              if (tab === 'video') processVideoCompress(files);
              else processAudioFiles(files);
            }
          }}
          className="w-full py-10 px-4 rounded-2xl border-2 border-dashed flex flex-col items-center justify-center gap-2.5 cursor-pointer transition-colors"
          style={{
            borderColor: isDragging ? 'var(--accent)' : 'var(--border-strong)',
            backgroundColor: isDragging ? 'var(--accent-soft)' : 'var(--bg-surface)',
          }}
        >
          <input
            ref={inputRef}
            type="file"
            multiple
            accept="video/*,audio/*,.mp4,.mkv,.mov,.webm,.avi,.flv,.m4v,.ts,.wmv"
            className="hidden"
            onChange={(e) => {
              const files = Array.from(e.target.files || []);
              if (files.length > 0) {
                if (tab === 'video') processVideoCompress(files);
                else processAudioFiles(files);
              }
              e.target.value = '';
            }}
          />
          <div className="w-11 h-11 rounded-xl flex items-center justify-center" style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--accent)' }}>
            {tab === 'video' ? <Film size={21} /> : <Upload size={21} />}
          </div>
          <div className="text-[14.5px] font-medium" style={{ color: 'var(--text-primary)' }}>
            {tab === 'video' ? '点击或拖入大视频（最大 1GB）' : '点击或拖入视频 / 音频文件'}
          </div>
        </div>
      ) : (
        <div className="fluent-card p-4 space-y-3.5">
          <input
            ref={gifInputRef}
            type="file"
            accept="video/*,.mp4,.mkv,.mov,.webm"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) handleSelectGifVideo(file);
              e.target.value = '';
            }}
          />
          {!gifFile ? (
            <button
              type="button"
              onClick={() => gifInputRef.current?.click()}
              className="w-full py-10 px-4 rounded-2xl border-2 border-dashed flex flex-col items-center justify-center gap-2.5 cursor-pointer transition-colors"
              style={{ borderColor: 'var(--border-strong)', backgroundColor: 'var(--bg-surface)' }}
            >
              <div className="w-11 h-11 rounded-xl flex items-center justify-center" style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--accent)' }}>
                <Smile size={21} />
              </div>
              <div className="text-[14.5px] font-medium" style={{ color: 'var(--text-primary)' }}>
                选一个短视频，截几秒变微信表情包
              </div>
            </button>
          ) : (
            <div className="space-y-3">
              <video crossOrigin="anonymous"
                src={gifVideoUrl}
                controls
                className="w-full max-h-60 rounded-xl bg-black"
                onLoadedMetadata={(e) => {
                  const dur = Math.max(1, Math.floor((e.currentTarget as HTMLVideoElement).duration || 10));
                  setGifDurationMax(dur);
                  setGifLength(Math.min(5, dur));
                }}
              />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <div className="flex justify-between text-[12px] mb-1 tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                    <span>开始秒数</span><span>{gifStart}s</span>
                  </div>
                  <input type="range" min={0} max={Math.max(0, gifDurationMax - 1)} step={1} value={gifStart} onChange={(e) => setGifStart(Number(e.target.value))} className="w-full accent-[var(--accent)]" />
                </div>
                <div>
                  <div className="flex justify-between text-[12px] mb-1 tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                    <span>截取时长</span><span>{gifLength}s</span>
                  </div>
                  <input type="range" min={1} max={Math.min(15, Math.max(1, gifDurationMax))} step={1} value={gifLength} onChange={(e) => setGifLength(Number(e.target.value))} className="w-full accent-[var(--accent)]" />
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => handleMakeGif('sticker')} disabled={!useServerFfmpeg} className="fluent-btn fluent-btn-primary h-9 px-4 text-[13px]">
                  微信表情包 ≤1MB
                </button>
                <button type="button" onClick={() => handleMakeGif('hd')} disabled={!useServerFfmpeg} className="fluent-btn fluent-btn-secondary h-9 px-4 text-[13px]">
                  高清动图
                </button>
                <button type="button" onClick={() => gifInputRef.current?.click()} className="fluent-btn fluent-btn-ghost h-9 px-3 text-[13px]">
                  换视频
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {entries.length > 0 && (
        <div className="space-y-3">
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => {
                for (const e of entries) if (e.localPreviewUrl) URL.revokeObjectURL(e.localPreviewUrl);
                setEntries([]);
              }}
              className="fluent-btn fluent-btn-ghost h-8 px-2.5 text-[12.5px]"
            >
              <Trash2 size={14} />清空结果
            </button>
          </div>
          {entries.map((entry) => (
            <div key={entry.id} className="fluent-card p-4 space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0 mt-0.5" style={{ backgroundColor: 'var(--accent-soft)', color: entry.status === 'error' ? 'var(--danger)' : 'var(--accent)' }}>
                    {entry.status === 'processing' ? <Loader2 size={18} className="animate-spin" /> : entry.kind === 'video' ? <Film size={18} /> : entry.kind === 'gif' ? <Smile size={18} /> : <FileAudio size={18} />}
                  </div>
                  <div className="min-w-0">
                    <div className="text-[13.5px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                      {entry.fileName || entry.sourceName}
                    </div>
                    <div className="text-[12px] mt-0.5 flex items-center gap-1.5 flex-wrap tabular-nums" style={{ color: 'var(--text-muted)' }}>
                      {entry.status === 'processing' && <span>正在本地处理…</span>}
                      {entry.status === 'error' && <span style={{ color: 'var(--danger)' }}>{entry.error}</span>}
                      {entry.status === 'done' && (
                        <>
                          <span>{formatBytes(entry.sourceSize)}</span>
                          <ArrowRight size={12} />
                          <span style={{ color: 'var(--success)', fontWeight: 600 }}>{formatBytes(entry.size || 0)}</span>
                          {entry.format && (
                            <span className="px-1.5 py-0.5 rounded text-[10.5px] font-semibold uppercase" style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}>
                              {entry.format}
                            </span>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                </div>
                {entry.status === 'done' && (
                  <div className="flex items-center gap-1.5 shrink-0">
                    <a href={entry.downloadUrl} download={entry.fileName || 'output'} className="fluent-btn fluent-btn-secondary h-8 px-3 text-[12.5px] no-underline">
                      <Download size={14} />保存
                    </a>
                    <button
                      type="button"
                      disabled={isOffline || entry.sending || entry.sentToRelay}
                      onClick={() => handleSendRelay(entry)}
                      className="fluent-btn fluent-btn-primary h-8 px-3 text-[12.5px]"
                    >
                      <Send size={13} />
                      {entry.sentToRelay ? '已发中转' : entry.sending ? '发送中…' : '发到中转站'}
                    </button>
                  </div>
                )}
              </div>
              {entry.status === 'done' && entry.mediaUrl && entry.kind === 'audio' && (
                <audio crossOrigin="anonymous" controls src={entry.mediaUrl} className="w-full h-9" preload="metadata" />
              )}
              {entry.status === 'done' && entry.mediaUrl && entry.kind === 'video' && (
                <video crossOrigin="anonymous" controls src={entry.mediaUrl} className="w-full max-h-60 rounded-lg bg-black" preload="metadata" />
              )}
              {entry.status === 'done' && entry.mediaUrl && entry.kind === 'gif' && (
                <img crossOrigin="anonymous" src={entry.mediaUrl} alt={entry.fileName} className="max-h-48 rounded-lg border" style={{ borderColor: 'var(--border-hairline)' }} />
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
