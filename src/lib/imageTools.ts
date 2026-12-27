import { isHeicFile } from './imageCompress';

export interface StitchResult {
  file: File;
  previewUrl: string;
  width: number;
  height: number;
  size: number;
}

async function decodeToImage(file: File): Promise<HTMLImageElement> {
  let blob: Blob = file;
  if (isHeicFile(file)) {
    const mod = await import('heic2any');
    const heic2any = mod.default || (mod as unknown as (opts: unknown) => Promise<Blob | Blob[]>);
    const out = await heic2any({ blob: file, toType: 'image/jpeg', quality: 0.92 });
    blob = Array.isArray(out) ? out[0] : out;
  }
  const url = URL.createObjectURL(blob);
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(`无法读取图片：${file.name}`));
      img.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function stitchImagesVertically(
  files: File[],
  options: { gap?: number; maxWidth?: number; bgColor?: string } = {}
): Promise<StitchResult> {
  if (files.length < 2) throw new Error('至少选择 2 张图片才能拼长图');
  const gap = Math.max(0, options.gap ?? 0);
  const maxAllowedWidth = options.maxWidth ?? 1440;
  const maxCanvasHeight = 12000;
  const bgColor = options.bgColor ?? '#FFFFFF';

  const decoded: HTMLImageElement[] = [];
  for (const f of files) {
    decoded.push(await decodeToImage(f));
  }

  let targetWidth = Math.min(
    maxAllowedWidth,
    Math.max(...decoded.map((img) => img.naturalWidth || 720))
  );

  const calcHeight = (w: number) =>
    decoded.reduce((sum, img) => sum + Math.round((img.naturalHeight / img.naturalWidth) * w), 0) +
    gap * (decoded.length - 1);

  let totalHeight = calcHeight(targetWidth);
  if (totalHeight > maxCanvasHeight) {
    const scale = (maxCanvasHeight - gap * (decoded.length - 1)) / Math.max(totalHeight - gap * (decoded.length - 1), 1);
    targetWidth = Math.max(480, Math.floor(targetWidth * scale));
    totalHeight = calcHeight(targetWidth);
  }

  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = Math.min(totalHeight, maxCanvasHeight);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('浏览器画布不可用');

  ctx.fillStyle = bgColor;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  let cursorY = 0;
  for (const img of decoded) {
    const drawH = Math.round((img.naturalHeight / img.naturalWidth) * targetWidth);
    ctx.drawImage(img, 0, cursorY, targetWidth, drawH);
    cursorY += drawH + gap;
  }

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('导出长图失败'))),
      'image/jpeg',
      0.92
    );
  });

  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '');
  const file = new File([blob], `长图_${stamp}.jpg`, { type: 'image/jpeg' });
  const previewUrl = URL.createObjectURL(file);

  return {
    file,
    previewUrl,
    width: canvas.width,
    height: canvas.height,
    size: file.size,
  };
}
