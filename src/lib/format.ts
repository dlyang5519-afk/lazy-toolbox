export function getTodayKey(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatHM(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function formatRelativeTime(ts: number): string {
  const diff = Date.now() - ts;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  const d = new Date(ts);
  const now = new Date();
  if (getTodayKey(d) === getTodayKey(now)) {
    return `今天 ${formatHM(ts)}`;
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (getTodayKey(d) === getTodayKey(yesterday)) {
    return `昨天 ${formatHM(ts)}`;
  }
  return `${d.getMonth() + 1}月${d.getDate()}日 ${formatHM(ts)}`;
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 2 : 1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatDaysUntilExpiry(expiresAt: number): string {
  const diffMs = expiresAt - Date.now();
  if (diffMs <= 0) return '即将清理';
  const hours = Math.ceil(diffMs / 3_600_000);
  if (hours < 24) return `${hours} 小时后清理`;
  const days = Math.ceil(diffMs / 86_400_000);
  return `${days} 天后清理`;
}

export function formatShortDate(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export async function copyToClipboard(text: string): Promise<boolean> {
  window.lazyDesktop?.ignoreNextClipboardText?.(text);
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  // HTTP LAN fallback (non-secure context on mobile/desktop)
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    textarea.style.top = '-9999px';
    textarea.setAttribute('readonly', 'true');
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, textarea.value.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export function isPreviewableFile(fileName: string | null, mimeType: string): 'pdf' | 'text' | 'audio' | 'video' | 'none' {
  const n = (fileName || '').toLowerCase();
  const m = (mimeType || '').toLowerCase();
  if (m === 'application/pdf' || n.endsWith('.pdf')) return 'pdf';
  if (m.startsWith('audio/') || /\.(mp3|wav|m4a|ogg|flac|aac)$/i.test(n)) return 'audio';
  if (m.startsWith('video/') || /\.(mp4|webm|mov|mkv)$/i.test(n)) return 'video';
  if (
    m.startsWith('text/') ||
    m === 'application/json' ||
    /\.(txt|md|json|log|csv|xml|yaml|yml|ini|js|ts|py|html|css)$/i.test(n)
  ) {
    return 'text';
  }
  return 'none';
}

export function applyGithubMirror(url: string, useMirror: boolean, mirrorPrefix: string): string {
  if (!useMirror || !/^https?:\/\//i.test(mirrorPrefix.trim())) return url;
  if (!url.startsWith('https://github.com/')) return url;
  const prefix = mirrorPrefix.trim().endsWith('/')
    ? mirrorPrefix.trim()
    : `${mirrorPrefix.trim()}/`;
  return `${prefix}${url}`;
}
