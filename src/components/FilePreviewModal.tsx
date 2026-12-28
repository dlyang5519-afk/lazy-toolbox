import { useEffect, useState } from 'react';
import { Download, X } from 'lucide-react';
import type { ClipItem } from '../types';
import { formatBytes, isPreviewableFile } from '../lib/format';
import { resolveServerUrl } from '../lib/offlineStore';

interface FilePreviewModalProps {
  clip: ClipItem | null;
  onClose: () => void;
}

export function FilePreviewModal({ clip, onClose }: FilePreviewModalProps) {
  const [textContent, setTextContent] = useState<string | null>(null);
  const [loadingText, setLoadingText] = useState(false);

  const previewUrl = clip?.storedName
    ? resolveServerUrl(`/uploads/${encodeURIComponent(clip.storedName)}`)
    : '';
  const downloadUrl = previewUrl ? `${previewUrl}?download=1` : '';
  const previewType =
    clip?.kind === 'image'
      ? 'image'
      : clip
        ? isPreviewableFile(clip.fileName, clip.mimeType)
        : 'none';

  useEffect(() => {
    if (!clip || previewType !== 'text' || !previewUrl) {
      setTextContent(null);
      return;
    }
    let cancelled = false;
    setLoadingText(true);
    fetch(previewUrl)
      .then((r) => r.text())
      .then((t) => {
        if (!cancelled) setTextContent(t.slice(0, 100_000));
      })
      .catch(() => {
        if (!cancelled) setTextContent('读取文件内容失败');
      })
      .finally(() => {
        if (!cancelled) setLoadingText(false);
      });
    return () => {
      cancelled = true;
    };
  }, [clip, previewType, previewUrl]);

  if (!clip) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-black/65 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={clip.fileName || '预览'}
        className="w-full max-w-4xl max-h-[90vh] fluent-card flex flex-col overflow-hidden animate-soft-in"
        style={{ boxShadow: 'var(--shadow-modal)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="px-4 py-3 border-b flex items-center gap-3 shrink-0"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <div className="flex-1 min-w-0">
            <div className="text-[14px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
              {clip.fileName || '预览'}
            </div>
            <div className="text-[12px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
              {formatBytes(clip.size)}
            </div>
          </div>
          <a
            href={downloadUrl}
            download={clip.fileName || undefined}
            className="fluent-btn fluent-btn-secondary h-9 px-3 text-[13px] no-underline"
          >
            <Download size={14} />
            保存原文件
          </a>
          <button
            type="button"
            onClick={onClose}
            className="fluent-btn fluent-btn-ghost w-9 h-9"
            aria-label="关闭预览"
          >
            <X size={18} />
          </button>
        </div>

        <div
          className="flex-1 min-h-0 overflow-auto p-3 sm:p-4 flex items-center justify-center"
          style={{ backgroundColor: 'var(--bg-subtle)' }}
        >
          {previewType === 'image' && (
            <img crossOrigin="anonymous"
              src={previewUrl}
              alt={clip.fileName || '图片预览'}
              className="max-w-full max-h-[74vh] object-contain rounded-lg"
            />
          )}
          {previewType === 'pdf' && (
            <iframe
              src={previewUrl}
              title={clip.fileName || 'PDF 预览'}
              className="w-full h-[74vh] rounded-lg border-0 bg-white"
            />
          )}
          {previewType === 'video' && (
            <video crossOrigin="anonymous"
              src={previewUrl}
              controls
              playsInline
              className="max-w-full max-h-[74vh] rounded-lg bg-black"
            />
          )}
          {previewType === 'audio' && (
            <div className="p-8 w-full max-w-md flex flex-col items-center gap-4">
              <audio crossOrigin="anonymous" src={previewUrl} controls className="w-full" />
            </div>
          )}
          {previewType === 'text' && (
            <pre
              className="w-full h-[70vh] overflow-auto p-4 rounded-lg text-[13px] leading-relaxed whitespace-pre-wrap break-words font-mono border"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--text-primary)',
              }}
            >
              {loadingText ? '加载中…' : textContent}
            </pre>
          )}
          {previewType === 'none' && (
            <div className="py-16 text-center space-y-3">
              <div className="text-[14px]" style={{ color: 'var(--text-secondary)' }}>
                此类文件暂不支持网页内直接预览
              </div>
              <a
                href={downloadUrl}
                download={clip.fileName || undefined}
                className="fluent-btn fluent-btn-primary h-10 px-5 text-[13.5px] no-underline"
              >
                <Download size={15} />
                下载到本地
              </a>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
