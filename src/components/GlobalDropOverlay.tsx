import { ClipboardPaste, FileAudio, ImageDown, Send } from 'lucide-react';
import { useState } from 'react';

export type DropZoneTarget =
  | 'clipboard'
  | 'compress'
  | 'compress-and-send'
  | 'media'
  | 'media-and-send';

export type DropContentKind = 'image' | 'video' | 'other';

interface GlobalDropOverlayProps {
  visible: boolean;
  kind: DropContentKind;
  onDropFiles: (files: File[], target: DropZoneTarget) => void;
  onCancel: () => void;
}

export function GlobalDropOverlay({
  visible,
  kind,
  onDropFiles,
  onCancel,
}: GlobalDropOverlayProps) {
  const [hoverZone, setHoverZone] = useState<DropZoneTarget | null>(null);

  if (!visible) return null;

  const handleDrop = (e: React.DragEvent, target: DropZoneTarget) => {
    e.preventDefault();
    e.stopPropagation();
    setHoverZone(null);
    const files = Array.from(e.dataTransfer.files || []);
    if (files.length > 0) onDropFiles(files, target);
    else onCancel();
  };

  const zones: {
    id: DropZoneTarget;
    title: string;
    hint: string;
    icon: typeof ClipboardPaste;
    tone: 'accent' | 'success';
  }[] =
    kind === 'image'
      ? [
          {
            id: 'clipboard',
            title: '丢进中转站',
            hint: '原图直传',
            icon: ClipboardPaste,
            tone: 'accent',
          },
          {
            id: 'compress',
            title: '压图 / 转 JPG',
            hint: '进图片工坊',
            icon: ImageDown,
            tone: 'success',
          },
          {
            id: 'compress-and-send',
            title: '压完直接发手机',
            hint: '一步到位',
            icon: Send,
            tone: 'accent',
          },
        ]
      : kind === 'video'
        ? [
            {
              id: 'clipboard',
              title: '丢进中转站',
              hint: '原视频直传',
              icon: ClipboardPaste,
              tone: 'accent',
            },
            {
              id: 'media',
              title: '进音视频工坊',
              hint: '抽音频 / 压微信视频 / 做表情',
              icon: FileAudio,
              tone: 'success',
            },
            {
              id: 'media-and-send',
              title: '抽音频直接发手机',
              hint: '一步到位',
              icon: Send,
              tone: 'accent',
            },
          ]
        : [
            {
              id: 'clipboard',
              title: '松手丢进剪贴板中转站',
              hint: '手机打开就能直接用',
              icon: ClipboardPaste,
              tone: 'accent',
            },
          ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-6 backdrop-blur-sm"
      style={{ backgroundColor: 'color-mix(in srgb, var(--bg-canvas) 82%, transparent)' }}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        setHoverZone(null);
        onCancel();
      }}
      onClick={onCancel}
    >
      <div
        className={`w-full ${zones.length === 1 ? 'max-w-lg' : 'max-w-4xl'} grid grid-cols-1 ${
          zones.length === 1 ? '' : 'sm:grid-cols-3'
        } gap-4`}
        onClick={(e) => e.stopPropagation()}
      >
        {zones.map((z) => {
          const Icon = z.icon;
          const active = hoverZone === z.id;
          const softVar = z.tone === 'success' ? 'var(--success-soft)' : 'var(--accent-soft)';
          const mainVar = z.tone === 'success' ? 'var(--success)' : 'var(--accent)';
          return (
            <div
              key={z.id}
              onDragEnter={() => setHoverZone(z.id)}
              onDragOver={(e) => {
                e.preventDefault();
                setHoverZone(z.id);
              }}
              onDragLeave={() => setHoverZone(null)}
              onDrop={(e) => handleDrop(e, z.id)}
              className="h-52 rounded-2xl border-2 border-dashed flex flex-col items-center justify-center gap-3 transition-all"
              style={{
                backgroundColor: active ? softVar : 'var(--bg-surface)',
                borderColor: active ? mainVar : 'var(--border-strong)',
              }}
            >
              <div
                className="w-12 h-12 rounded-xl flex items-center justify-center"
                style={{ backgroundColor: softVar, color: mainVar }}
              >
                <Icon size={24} />
              </div>
              <div className="text-[15px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                {z.title}
              </div>
              <div className="text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
                {z.hint}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
