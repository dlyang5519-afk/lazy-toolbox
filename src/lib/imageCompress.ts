import imageCompression from 'browser-image-compression';

export type OutputFormat = 'original' | 'image/jpeg' | 'image/webp' | 'image/png';

export interface CompressOptions {
  maxSizeMB: number;
  maxWidthOrHeight?: number;
  quality: number; // 0.1 - 1.0
  format: OutputFormat;
}

export interface CompressResult {
  file: File;
  previewUrl: string;
  originalSize: number;
  compressedSize: number;
  width: number;
  height: number;
}

function getExtensionForMime(mime: string, originalName: string): string {
  if (mime === 'image/jpeg') return '.jpg';
  if (mime === 'image/webp') return '.webp';
  if (mime === 'image/png') return '.png';
  const match = originalName.match(/(\.[a-zA-Z0-9]+)$/);
  return match ? match[1] : '.jpg';
}

function replaceExtension(name: string, newExt: string): string {
  const base = name.replace(/\.[a-zA-Z0-9]+$/, '') || 'image';
  return `${base}${newExt}`;
}

export function isHeicFile(file: File): boolean {
  const type = (file.type || '').toLowerCase();
  return (
    type === 'image/heic' ||
    type === 'image/heif' ||
    /\.(heic|heif)$/i.test(file.name || '')
  );
}

async function normalizeHeicToJpeg(sourceFile: File): Promise<File> {
  if (!isHeicFile(sourceFile)) return sourceFile;
  const mod = await import('heic2any');
  const heic2any = mod.default || (mod as unknown as (opts: unknown) => Promise<Blob | Blob[]>);
  const converted = await heic2any({
    blob: sourceFile,
    toType: 'image/jpeg',
    quality: 0.92,
  });
  const blob = Array.isArray(converted) ? converted[0] : converted;
  return new File([blob], replaceExtension(sourceFile.name, '.jpg'), {
    type: 'image/jpeg',
  });
}

function readImageDimensions(blob: Blob): Promise<{ width: number; height: number }> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      resolve({ width: img.naturalWidth, height: img.naturalHeight });
      URL.revokeObjectURL(url);
    };
    img.onerror = () => {
      resolve({ width: 0, height: 0 });
      URL.revokeObjectURL(url);
    };
    img.src = url;
  });
}

export async function compressImageFile(
  sourceFile: File,
  options: CompressOptions
): Promise<CompressResult> {
  const normalizedInput = await normalizeHeicToJpeg(sourceFile);
  const targetMime =
    options.format === 'original'
      ? normalizedInput.type || 'image/jpeg'
      : options.format;

  const compressedBlob = await imageCompression(normalizedInput, {
    maxSizeMB: Math.max(0.05, options.maxSizeMB),
    maxWidthOrHeight: options.maxWidthOrHeight || 2560,
    initialQuality: options.quality,
    fileType: targetMime,
    useWebWorker: true,
    alwaysKeepResolution: false,
  });

  const ext = getExtensionForMime(compressedBlob.type || targetMime, sourceFile.name);
  const finalName = replaceExtension(sourceFile.name, ext);
  const resultFile = new File([compressedBlob], finalName, {
    type: compressedBlob.type || targetMime,
  });

  const dims = await readImageDimensions(resultFile);
  const previewUrl = URL.createObjectURL(resultFile);

  return {
    file: resultFile,
    previewUrl,
    originalSize: sourceFile.size,
    compressedSize: resultFile.size,
    width: dims.width,
    height: dims.height,
  };
}
