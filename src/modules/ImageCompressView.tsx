import { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Download,
  ImageDown,
  ImagePlus,
  Layers,
  Send,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  compressImageFile,
  type CompressResult,
  type OutputFormat,
} from '../lib/imageCompress';
import { stitchImagesVertically, type StitchResult } from '../lib/imageTools';
import { androidBridge } from '../lib/androidBridge';
import { formatBytes } from '../lib/format';
import { InfoTip } from '../components/InfoTip';

interface CompressedEntry {
  id: string;
  sourceFile: File;
  status: 'processing' | 'done' | 'error';
  result?: CompressResult;
  error?: string;
  sentToRelay?: boolean;
}

interface ImageCompressViewProps {
  incomingFiles: File[];
  isOffline?: boolean;
  onConsumedIncoming: () => void;
  onSendToClipboard: (file: File) => Promise<void>;
  onToast: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

const PRESETS = [
  { id: 'tojpg', label: '无脑转通用 JPG', maxSizeMB: 10, maxWidth: 4096, quality: 0.92 },
  { id: 'idphoto', label: '证件照 ≤200KB', maxSizeMB: 0.2, maxWidth: 1600, quality: 0.8 },
  { id: 'daily', label: '日常 ≤500KB', maxSizeMB: 0.5, maxWidth: 1920, quality: 0.82 },
  { id: 'hd', label: '高清 ≤1MB', maxSizeMB: 1.0, maxWidth: 2560, quality: 0.88 },
  { id: 'custom', label: '自定义', maxSizeMB: 0.8, maxWidth: 2048, quality: 0.82 },
] as const;

export function ImageCompressView({
  incomingFiles,
  isOffline = false,
  onConsumedIncoming,
  onSendToClipboard,
  onToast,
}: ImageCompressViewProps) {
  const [tab, setTab] = useState<'compress' | 'stitch'>('compress');
  const [presetId, setPresetId] = useState<(typeof PRESETS)[number]['id']>('daily');
  const [customMaxKB, setCustomMaxKB] = useState(500);
  const [customQuality, setCustomQuality] = useState(80);
  const [format, setFormat] = useState<OutputFormat>('image/jpeg');
  const [entries, setEntries] = useState<CompressedEntry[]>([]);
  const [isDragging, setIsDragging] = useState(false);

  // Stitch tab state
  const [stitchFiles, setStitchFiles] = useState<{ id: string; file: File; thumb: string }[]>([]);
  const [stitching, setStitching] = useState(false);
  const [stitchResult, setStitchResult] = useState<StitchResult | null>(null);
  const [stitchSent, setStitchSent] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);
  const stitchInputRef = useRef<HTMLInputElement>(null);
  const urlsRef = useRef<string[]>([]);
  const hasNative = androidBridge.isAvailable();

  useEffect(() => {
    return () => {
      for (const u of urlsRef.current) URL.revokeObjectURL(u);
    };
  }, []);

  const getCurrentOptions = () => {
    if (presetId === 'custom') {
      return {
        maxSizeMB: Math.max(0.05, customMaxKB / 1024),
        maxWidthOrHeight: 2560,
        quality: customQuality / 100,
        format,
      };
    }
    const p = PRESETS.find((x) => x.id === presetId) || PRESETS[2];
    return {
      maxSizeMB: p.maxSizeMB,
      maxWidthOrHeight: p.maxWidth,
      quality: p.quality,
      format: presetId === 'tojpg' ? ('image/jpeg' as OutputFormat) : format,
    };
  };

  const processFiles = async (files: File[]) => {
    const images = files.filter(
      (f) => f.type.startsWith('image/') || /\.(png|jpe?g|webp|bmp|heic|heif|avif)$/i.test(f.name)
    );
    if (images.length === 0) {
      onToast('请选择图片文件', 'info');
      return;
    }

    const opts = getCurrentOptions();
    const newItems: CompressedEntry[] = images.map((file, idx) => ({
      id: `${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
      sourceFile: file,
      status: 'processing',
    }));

    setEntries((prev) => [...newItems, ...prev]);

    for (const item of newItems) {
      try {
        const result = await compressImageFile(item.sourceFile, opts);
        urlsRef.current.push(result.previewUrl);
        setEntries((prev) =>
          prev.map((e) => (e.id === item.id ? { ...e, status: 'done', result } : e))
        );
      } catch (err) {
        setEntries((prev) =>
          prev.map((e) =>
            e.id === item.id
              ? { ...e, status: 'error', error: (err as Error).message || '处理失败' }
              : e
          )
        );
      }
    }
  };

  useEffect(() => {
    if (incomingFiles.length > 0) {
      setTab('compress');
      processFiles(incomingFiles);
      onConsumedIncoming();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incomingFiles]);

  const handleAddStitchFiles = (files: File[]) => {
    const valid = files.filter(
      (f) => f.type.startsWith('image/') || /\.(png|jpe?g|webp|bmp|heic|heif|avif)$/i.test(f.name)
    );
    if (valid.length === 0) return;
    const added = valid.map((file, i) => {
      const thumb = URL.createObjectURL(file);
      urlsRef.current.push(thumb);
      return { id: `${Date.now()}_${i}_${Math.random().toString(36).slice(2, 5)}`, file, thumb };
    });
    setStitchFiles((prev) => [...prev, ...added]);
    setStitchResult(null);
    setStitchSent(false);
  };

  const moveStitchItem = (idx: number, dir: -1 | 1) => {
    setStitchFiles((prev) => {
      const next = [...prev];
      const target = idx + dir;
      if (target < 0 || target >= next.length) return prev;
      [next[idx], next[target]] = [next[target], next[idx]];
      return next;
    });
  };

  const handleStitch = async (gap: number) => {
    if (stitchFiles.length < 2) {
      onToast('至少添加 2 张图片', 'info');
      return;
    }
    setStitching(true);
    try {
      const res = await stitchImagesVertically(
        stitchFiles.map((x) => x.file),
        { gap }
      );
      urlsRef.current.push(res.previewUrl);
      setStitchResult(res);
      setStitchSent(false);
      onToast('长图已拼好', 'success');
    } catch (err) {
      onToast((err as Error).message, 'error');
    } finally {
      setStitching(false);
    }
  };

  const handleSaveToGallery = async (url: string, name: string) => {
    try {
      await androidBridge.saveImageToGallery(url, name, 'image/jpeg');
      onToast('已存进手机相册', 'success');
    } catch (err) {
      onToast((err as Error).message, 'error');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h1 className="text-[22px] font-semibold tracking-tight" style={{ color: 'var(--text-primary)' }}>
            图片工坊
          </h1>
          <InfoTip text="全部在本地处理不上传；支持把苹果 .heic / .webp 无脑转通用 JPG" />
        </div>
        <div
          className="inline-flex p-1 rounded-xl"
          style={{ backgroundColor: 'var(--bg-subtle)' }}
        >
          {(
            [
              { id: 'compress', label: '压图 / 转JPG' },
              { id: 'stitch', label: '一键拼长图' },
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

      {tab === 'compress' ? (
        <>
          <div className="fluent-card p-4 space-y-3.5">
            <div className="flex flex-wrap gap-2">
              {PRESETS.map((p) => {
                const active = presetId === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      setPresetId(p.id);
                      if (p.id === 'tojpg') setFormat('image/jpeg');
                    }}
                    className="h-9 px-3 rounded-lg text-[13px] font-medium cursor-pointer border transition-colors tabular-nums"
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
            </div>

            {presetId === 'custom' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                <div>
                  <div className="flex justify-between text-[12.5px] mb-1 tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                    <span>上限体积</span><span>{customMaxKB} KB</span>
                  </div>
                  <input type="range" min={80} max={3000} step={20} value={customMaxKB} onChange={(e) => setCustomMaxKB(Number(e.target.value))} className="w-full accent-[var(--accent)]" />
                </div>
                <div>
                  <div className="flex justify-between text-[12.5px] mb-1 tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                    <span>初始画质</span><span>{customQuality}%</span>
                  </div>
                  <input type="range" min={30} max={95} step={5} value={customQuality} onChange={(e) => setCustomQuality(Number(e.target.value))} className="w-full accent-[var(--accent)]" />
                </div>
              </div>
            )}

            {presetId !== 'tojpg' && (
              <div className="flex flex-wrap gap-2">
                {(
                  [
                    { id: 'image/jpeg', label: 'JPG（通用最小）' },
                    { id: 'image/webp', label: 'WebP（更省体积）' },
                    { id: 'original', label: '保持原格式' },
                    { id: 'image/png', label: 'PNG（透明背景）' },
                  ] as const
                ).map((opt) => {
                  const active = format === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setFormat(opt.id)}
                      className="h-8 px-3 rounded-lg text-[12.5px] font-medium cursor-pointer border transition-colors"
                      style={{
                        backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
                        borderColor: active ? 'var(--accent)' : 'var(--border-hairline)',
                        color: active ? 'var(--accent)' : 'var(--text-secondary)',
                      }}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <input
            ref={inputRef}
            type="file"
            accept="image/*,.heic,.heif,.webp,.avif"
            multiple
            className="hidden"
            onChange={(e) => {
              const files = Array.from(e.target.files || []);
              if (files.length) processFiles(files);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setIsDragging(false);
              const files = Array.from(e.dataTransfer.files || []);
              if (files.length) processFiles(files);
            }}
            className="w-full py-10 px-4 rounded-2xl border-2 border-dashed flex flex-col items-center justify-center gap-2.5 cursor-pointer transition-colors"
            style={{
              backgroundColor: isDragging ? 'var(--accent-soft)' : 'var(--bg-surface)',
              borderColor: isDragging ? 'var(--accent)' : 'var(--border-strong)',
            }}
          >
            <div className="w-11 h-11 rounded-xl flex items-center justify-center" style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--accent)' }}>
              <Upload size={20} />
            </div>
            <div className="text-[14.5px] font-medium" style={{ color: 'var(--text-primary)' }}>
              点击选择或拖入图片（含 HEIC / WebP）
            </div>
          </button>

          {entries.length > 0 && (
            <div className="space-y-2.5">
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => {
                    for (const e of entries) if (e.result?.previewUrl) URL.revokeObjectURL(e.result.previewUrl);
                    setEntries([]);
                  }}
                  className="fluent-btn fluent-btn-ghost h-8 px-2.5 text-[12.5px]"
                >
                  <Trash2 size={14} />清空结果
                </button>
              </div>
              {entries.map((entry) => {
                const res = entry.result;
                const ratio = res && res.originalSize > 0 ? Math.round((1 - res.compressedSize / res.originalSize) * 100) : 0;
                return (
                  <div key={entry.id} className="fluent-card p-3.5 flex flex-col sm:flex-row sm:items-center gap-3.5">
                    <div className="w-full sm:w-20 h-32 sm:h-20 rounded-lg overflow-hidden shrink-0 flex items-center justify-center border" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}>
                      {res ? <img src={res.previewUrl} alt={res.file.name} className="w-full h-full object-cover" /> : <ImageDown size={22} style={{ color: 'var(--text-muted)' }} />}
                    </div>
                    <div className="flex-1 min-w-0 space-y-1">
                      <div className="text-[14px] font-medium truncate" style={{ color: 'var(--text-primary)' }}>{res?.file.name || entry.sourceFile.name}</div>
                      {entry.status === 'processing' && <div className="text-[12.5px]" style={{ color: 'var(--text-muted)' }}>正在本地处理…</div>}
                      {entry.status === 'error' && <div className="text-[12.5px]" style={{ color: 'var(--danger)' }}>{entry.error}</div>}
                      {res && (
                        <div className="flex flex-wrap items-center gap-1.5 text-[12.5px] tabular-nums">
                          <span style={{ color: 'var(--text-muted)' }}>{formatBytes(res.originalSize)}</span>
                          <ArrowRight size={13} style={{ color: 'var(--text-muted)' }} />
                          <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>{formatBytes(res.compressedSize)}</span>
                          <span className="px-1.5 py-0.5 rounded text-[11.5px] font-medium" style={{ backgroundColor: ratio > 0 ? 'var(--success-soft)' : 'var(--bg-subtle)', color: ratio > 0 ? 'var(--success)' : 'var(--text-secondary)' }}>
                            {ratio > 0 ? `省 ${ratio}%` : '已转 JPG'}
                          </span>
                          {res.width > 0 && <span style={{ color: 'var(--text-muted)' }}>· {res.width}×{res.height}</span>}
                        </div>
                      )}
                    </div>
                    {res && (
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={async () => {
                            await onSendToClipboard(res.file);
                            setEntries((prev) => prev.map((e) => (e.id === entry.id ? { ...e, sentToRelay: true } : e)));
                          }}
                          className="fluent-btn fluent-btn-secondary h-9 px-3 text-[12.5px]"
                        >
                          <Send size={13} />
                          {entry.sentToRelay ? '已发中转' : isOffline ? '先暂存' : '发到中转站'}
                        </button>
                        {hasNative ? (
                          <button type="button" onClick={() => handleSaveToGallery(res.previewUrl, res.file.name)} className="fluent-btn fluent-btn-primary h-9 px-3.5 text-[12.5px]">
                            <ImagePlus size={14} />存相册
                          </button>
                        ) : (
                          <a href={res.previewUrl} download={res.file.name} className="fluent-btn fluent-btn-primary h-9 px-3.5 text-[12.5px] no-underline">
                            <Download size={14} />保存
                          </a>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </>
      ) : (
        <div className="space-y-4">
          <input
            ref={stitchInputRef}
            type="file"
            accept="image/*,.heic,.heif,.webp"
            multiple
            className="hidden"
            onChange={(e) => {
              const files = Array.from(e.target.files || []);
              if (files.length) handleAddStitchFiles(files);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => stitchInputRef.current?.click()}
            className="w-full py-8 px-4 rounded-2xl border-2 border-dashed flex flex-col items-center justify-center gap-2 cursor-pointer transition-colors"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-strong)' }}
          >
            <Layers size={22} style={{ color: 'var(--accent)' }} />
            <div className="text-[14px] font-medium" style={{ color: 'var(--text-primary)' }}>
              添加多张截图（至少 2 张）
            </div>
          </button>

          {stitchFiles.length > 0 && (
            <div className="fluent-card p-3.5 space-y-3">
              <div className="space-y-2">
                {stitchFiles.map((item, idx) => (
                  <div key={item.id} className="flex items-center gap-3 p-2 rounded-lg" style={{ backgroundColor: 'var(--bg-subtle)' }}>
                    <img src={item.thumb} alt="" className="w-10 h-10 rounded object-cover shrink-0" />
                    <div className="flex-1 min-w-0 text-[13px] truncate" style={{ color: 'var(--text-primary)' }}>
                      {idx + 1}. {item.file.name}
                    </div>
                    <div className="flex items-center gap-1">
                      <button type="button" onClick={() => moveStitchItem(idx, -1)} disabled={idx === 0} className="fluent-btn fluent-btn-ghost w-7 h-7"><ArrowUp size={13} /></button>
                      <button type="button" onClick={() => moveStitchItem(idx, 1)} disabled={idx === stitchFiles.length - 1} className="fluent-btn fluent-btn-ghost w-7 h-7"><ArrowDown size={13} /></button>
                      <button type="button" onClick={() => setStitchFiles((prev) => prev.filter((x) => x.id !== item.id))} className="fluent-btn fluent-btn-ghost w-7 h-7"><Trash2 size={13} /></button>
                    </div>
                  </div>
                ))}
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={stitching || stitchFiles.length < 2} onClick={() => handleStitch(0)} className="fluent-btn fluent-btn-primary h-9 px-4 text-[13px]">
                  {stitching ? '拼接中…' : '无缝竖拼'}
                </button>
                <button type="button" disabled={stitching || stitchFiles.length < 2} onClick={() => handleStitch(18)} className="fluent-btn fluent-btn-secondary h-9 px-4 text-[13px]">
                  留白间距拼
                </button>
                <button type="button" onClick={() => { setStitchFiles([]); setStitchResult(null); }} className="fluent-btn fluent-btn-ghost h-9 px-3 text-[13px]">
                  清空
                </button>
              </div>
            </div>
          )}

          {stitchResult && (
            <div className="fluent-card p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-[13px] tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                  {stitchResult.width}×{stitchResult.height} · {formatBytes(stitchResult.size)}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      await onSendToClipboard(stitchResult.file);
                      setStitchSent(true);
                    }}
                    className="fluent-btn fluent-btn-secondary h-9 px-3 text-[12.5px]"
                  >
                    <Send size={13} />
                    {stitchSent ? '已发中转' : isOffline ? '先暂存' : '发到中转站'}
                  </button>
                  {hasNative ? (
                    <button type="button" onClick={() => handleSaveToGallery(stitchResult.previewUrl, stitchResult.file.name)} className="fluent-btn fluent-btn-primary h-9 px-3.5 text-[12.5px]">
                      <ImagePlus size={14} />存相册
                    </button>
                  ) : (
                    <a href={stitchResult.previewUrl} download={stitchResult.file.name} className="fluent-btn fluent-btn-primary h-9 px-3.5 text-[12.5px] no-underline">
                      <Download size={14} />保存
                    </a>
                  )}
                </div>
              </div>
              <img src={stitchResult.previewUrl} alt="拼接结果" className="w-full max-h-[420px] object-contain rounded-lg border" style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-subtle)' }} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
