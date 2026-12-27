import type {
  ApkInfo,
  AppSettings,
  BootstrapPayload,
  ClipItem,
  MediaCapabilities,
  MediaExtractResult,
  NetworkSnapshot,
  Reminder,
  SoftwareItem,
} from './types';
import { getServerOrigin } from './lib/offlineStore';

async function requestJson<T>(
  path: string,
  options?: RequestInit,
  timeoutMs = 5000
): Promise<T> {
  const origin = getServerOrigin();
  if (origin === '' && path.startsWith('/api/') && typeof window !== 'undefined' && window.location.protocol === 'https:' && window.location.hostname === 'localhost' && !window.location.port) {
    throw new Error('尚未配置电脑局域网地址');
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);

  try {
    const resp = await fetch(`${origin}${path}`, {
      headers: {
        ...(options?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
        ...(options?.headers || {}),
      },
      signal: controller.signal,
      ...options,
    });
    if (!resp.ok) {
      let message = `请求失败 (${resp.status})`;
      try {
        const data = await resp.json();
        if (data?.error) message = data.error;
      } catch {
        // ignore
      }
      throw new Error(message);
    }
    return resp.json() as Promise<T>;
  } finally {
    window.clearTimeout(timer);
  }
}

export const api = {
  health: () => requestJson<{ ok: boolean; port: number }>('/api/health', undefined, 2500),
  apkInfo: () => requestJson<ApkInfo>('/api/apk-info', undefined, 3000),
  bootstrap: () => requestJson<BootstrapPayload>('/api/bootstrap', undefined, 4000),
  network: (ip?: string) =>
    requestJson<NetworkSnapshot>(
      ip ? `/api/network?ip=${encodeURIComponent(ip)}` : '/api/network',
      undefined,
      4000
    ),

  // Offline reconnect merge
  syncOffline: (payload: { reminders: Reminder[]; waterLogs: Record<string, number> }) =>
    requestJson<{ reminders: Reminder[]; waterLogs: Record<string, number> }>(
      '/api/sync/offline',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      6000
    ),

  // Reminders
  getReminders: () =>
    requestJson<{ reminders: Reminder[]; waterLogs: Record<string, number> }>('/api/reminders'),
  createReminder: (payload: Partial<Reminder>) =>
    requestJson<{ reminder: Reminder }>('/api/reminders', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateReminder: (id: string, payload: Partial<Reminder>) =>
    requestJson<{ reminder: Reminder }>(`/api/reminders/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  deleteReminder: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/reminders/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  checkinReminder: (id: string, slotKey: string, done: boolean) =>
    requestJson<{ reminder: Reminder }>(`/api/reminders/${encodeURIComponent(id)}/checkin`, {
      method: 'POST',
      body: JSON.stringify({ slotKey, done }),
    }),
  snoozeReminder: (id: string, minutes: number, slotKey?: string) =>
    requestJson<{ reminder: Reminder }>(`/api/reminders/${encodeURIComponent(id)}/snooze`, {
      method: 'POST',
      body: JSON.stringify({ minutes, slotKey }),
    }),
  logWater: (date: string, delta: number) =>
    requestJson<{ date: string; count: number }>('/api/water/log', {
      method: 'POST',
      body: JSON.stringify({ date, delta }),
    }),
  testNotify: () =>
    requestJson<{
      ok: boolean;
      pcNativeToast: boolean;
      pushResult: { ok?: boolean; skipped?: boolean; error?: string; channel?: string };
    }>('/api/reminders/test-notify', { method: 'POST' }),

  // Clipboard / Relay
  getClips: () => requestJson<{ clips: ClipItem[] }>('/api/clips'),
  addTextClip: (text: string, pinned = false, extra?: { source?: string; openOnPc?: boolean }) =>
    requestJson<{ clip: ClipItem; openedUrl?: string | null }>('/api/clips/text', {
      method: 'POST',
      body: JSON.stringify({ text, pinned, ...(extra || {}) }),
    }),
  uploadClipFile: (file: File | Blob, fileName?: string, caption = '') => {
    const fd = new FormData();
    if (file instanceof File) {
      fd.append('file', file, fileName || file.name);
    } else {
      fd.append('file', file, fileName || `image-${Date.now()}.png`);
    }
    if (caption) fd.append('caption', caption);
    return requestJson<{ clip: ClipItem }>(
      '/api/clips/upload',
      {
        method: 'POST',
        body: fd,
      },
      30_000
    );
  },
  updateClip: (id: string, payload: { pinned?: boolean; text?: string }) =>
    requestJson<{ clip: ClipItem }>(`/api/clips/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteClip: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/clips/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  clearClips: () =>
    requestJson<{ ok: boolean; deleted: number }>('/api/clips', { method: 'DELETE' }),

  // Media audio extraction
  mediaCapabilities: () =>
    requestJson<MediaCapabilities>('/api/media/capabilities', undefined, 3000),
  extractAudio: (file: File, format: 'mp3' | 'm4a' | 'wav', quality: 'standard' | 'high') => {
    const fd = new FormData();
    fd.append('file', file, file.name);
    fd.append('format', format);
    fd.append('quality', quality);
    return requestJson<MediaExtractResult>(
      '/api/media/extract',
      {
        method: 'POST',
        body: fd,
      },
      10 * 60_000
    );
  },
  compressVideo: (file: File, preset: 'wechat' | 'half' | 'remux', mute = false) => {
    const fd = new FormData();
    fd.append('file', file, file.name);
    fd.append('preset', preset);
    fd.append('mute', mute ? '1' : '0');
    return requestJson<MediaExtractResult>(
      '/api/media/video-compress',
      {
        method: 'POST',
        body: fd,
      },
      20 * 60_000
    );
  },
  createGif: (file: File, startSec: number, durationSec: number, preset: 'sticker' | 'hd') => {
    const fd = new FormData();
    fd.append('file', file, file.name);
    fd.append('startSec', String(startSec));
    fd.append('durationSec', String(durationSec));
    fd.append('preset', preset);
    return requestJson<MediaExtractResult>(
      '/api/media/gif',
      {
        method: 'POST',
        body: fd,
      },
      5 * 60_000
    );
  },
  sendMediaToClip: (id: string) =>
    requestJson<{ clip: ClipItem }>(`/api/media/to-clip/${encodeURIComponent(id)}`, {
      method: 'POST',
    }),

  // Software Hub
  getSoftware: () => requestJson<{ software: SoftwareItem[] }>('/api/software'),
  refreshSoftware: (id?: string) =>
    requestJson<{ software?: SoftwareItem[]; item?: SoftwareItem }>(
      '/api/software/refresh',
      {
        method: 'POST',
        body: JSON.stringify(id ? { id } : {}),
      },
      12_000
    ),
  addSoftware: (payload: {
    name?: string;
    repo?: string;
    directUrl?: string;
    tag?: string;
    desc?: string;
    wingetId?: string;
  }) =>
    requestJson<{ item: SoftwareItem }>(
      '/api/software',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      10_000
    ),
  deleteSoftware: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/software/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  // Settings
  updateSettings: (payload: Partial<AppSettings>) =>
    requestJson<{ settings: AppSettings }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
};
