import { getDefaultDb, normalizeSettings } from '../../server/defaults.mjs';
import type {
  AppSettings,
  ClipItem,
  Reminder,
  SoftwareItem,
} from '../types';

const STATE_KEY = 'lazybox.offline.state.v1';
const ORIGIN_KEY = 'lazybox.serverOrigin.v1';
const DIRTY_KEY = 'lazybox.offline.dirty.v1';

export interface OfflineSnapshot {
  reminders: Reminder[];
  waterLogs: Record<string, number>;
  clips: ClipItem[];
  software: SoftwareItem[];
  settings: AppSettings;
  savedAt: number;
}

export const DEFAULT_SETTINGS = normalizeSettings() as AppSettings;

export function getDefaultOfflineSnapshot(): OfflineSnapshot {
  const { reminders, settings, software } = getDefaultDb();
  return {
    reminders: reminders as Reminder[], waterLogs: {}, clips: [],
    software: software.map(item => ({ ...item, release: null })) as SoftwareItem[],
    settings: settings as AppSettings, savedAt: Date.now(),
  };
}

export function isAndroidShell(): boolean {
  if (import.meta.env.VITE_ANDROID_SHELL === '1') return true;
  if (typeof window === 'undefined') return false;
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  if (cap?.isNativePlatform?.()) return true;
  return (
    window.location.protocol === 'https:' &&
    window.location.hostname === 'localhost' &&
    !window.location.port
  );
}

export function normalizeOrigin(raw: string): string {
  const trimmed = String(raw || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `http://${trimmed}`;
}

export function getServerOrigin(): string {
  if (!isAndroidShell()) return '';
  try {
    const saved = localStorage.getItem(ORIGIN_KEY);
    if (saved) return normalizeOrigin(saved);
  } catch {
    // ignore
  }
  const envDefault = String(import.meta.env.VITE_DEFAULT_PC_URL || '').trim();
  return normalizeOrigin(envDefault);
}

export function setServerOrigin(url: string): string {
  const clean = normalizeOrigin(url);
  try {
    if (clean) localStorage.setItem(ORIGIN_KEY, clean);
    else localStorage.removeItem(ORIGIN_KEY);
  } catch {
    // ignore
  }
  return clean;
}

export function resolveServerUrl(relPath: string): string {
  if (!relPath) return '';
  if (/^https?:\/\//i.test(relPath)) return relPath;
  const origin = getServerOrigin();
  return `${origin}${relPath.startsWith('/') ? relPath : `/${relPath}`}`;
}

export function loadOfflineSnapshot(): OfflineSnapshot {
  try {
    const raw = localStorage.getItem(STATE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<OfflineSnapshot>;
      const fallback = getDefaultOfflineSnapshot();
      return {
        reminders: Array.isArray(parsed.reminders) ? parsed.reminders : fallback.reminders,
        waterLogs: parsed.waterLogs && typeof parsed.waterLogs === 'object' ? parsed.waterLogs : {},
        clips: Array.isArray(parsed.clips) ? parsed.clips : [],
        software:
          Array.isArray(parsed.software) && parsed.software.length > 0
            ? parsed.software
            : fallback.software,
        settings: normalizeSettings(parsed.settings) as AppSettings,
        savedAt: Number(parsed.savedAt) || Date.now(),
      };
    }
  } catch {
    // ignore corrupt cache
  }
  return getDefaultOfflineSnapshot();
}

export function saveOfflineSnapshot(snapshot: Omit<OfflineSnapshot, 'savedAt'>) {
  try {
    const data: OfflineSnapshot = {
      ...snapshot,
      savedAt: Date.now(),
    };
    localStorage.setItem(STATE_KEY, JSON.stringify(data));
  } catch {
    // quota or private browsing
  }
}

export function isOfflineDirty(): boolean {
  try {
    return localStorage.getItem(DIRTY_KEY) === '1';
  } catch {
    return false;
  }
}

export function setOfflineDirty(dirty: boolean) {
  try {
    if (dirty) localStorage.setItem(DIRTY_KEY, '1');
    else localStorage.removeItem(DIRTY_KEY);
  } catch {
    // ignore
  }
}

export function createLocalId(prefix = 'id'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}
