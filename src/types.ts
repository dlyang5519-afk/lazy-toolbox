export type ThemePreference = 'system' | 'light' | 'dark';

export type ConnectionStatus = 'online' | 'offline' | 'checking';

export interface ApkInfo {
  available: boolean;
  size: number;
  fileName?: string;
  downloadPath: string;
}

export type ModuleId = 'reminders' | 'clipboard' | 'compress' | 'media' | 'software';

export interface Reminder {
  id: string;
  type: 'med' | 'water' | 'bill';
  title: string;
  note: string;
  enabled: boolean;
  // med
  times?: string[];
  checkins?: Record<string, number>;
  firedKeys?: Record<string, number>;
  // water
  intervalMinutes?: number;
  startTime?: string;
  endTime?: string;
  dailyGoal?: number;
  lastFiredAt?: number | null;
  lastDrinkAt?: number;
  // bill
  cycle?: 'monthly' | 'once';
  dayOfMonth?: number;
  targetDate?: string;
  remindDaysBefore?: number;
  time?: string;
  snoozes?: Record<string, number>;
  snoozedUntil?: number | null;
  snoozeSlotKey?: string | null;
  createdAt: number;
}

export interface DueReminderEvent {
  reminderId: string;
  slotKey: string;
  title: string;
  message: string;
  type: 'med' | 'water' | 'bill';
  firedAt: number;
  isTest?: boolean;
}

export interface ClipItem {
  id: string;
  kind: 'text' | 'image' | 'file';
  text: string;
  fileName: string | null;
  storedName: string | null;
  mimeType: string;
  size: number;
  createdAt: number;
  expiresAt: number;
  pinned: boolean;
}

export interface ReleaseAsset {
  name: string;
  url: string;
  size: number;
}

export interface GitHubReleaseInfo {
  repo: string;
  tagName: string | null;
  publishedAt: string | null;
  htmlUrl: string;
  winAsset: ReleaseAsset | null;
  apkAsset: ReleaseAsset | null;
  allAssetsCount?: number;
  fetchedAt?: number;
  stale?: boolean;
  error?: string;
}

export interface SoftwareItem {
  id: string;
  name: string;
  type: 'github' | 'direct';
  repo?: string;
  directUrl?: string;
  fallbackUrl?: string;
  wingetId?: string;
  tag: string;
  desc: string;
  builtin?: boolean;
  release: GitHubReleaseInfo | null;
}

export interface DockWidgetFlags {
  clipboard: boolean;
  dropZone: boolean;
  shelf: boolean;
  windowControl: boolean;
  quickActions: boolean;
  quickCheckin: boolean;
  keepAwake: boolean;
}

export interface DockSettings {
  enabled: boolean;
  edge: 'right' | 'left';
  yRatio: number;
  triggerMode: 'hover' | 'click';
  hideInFullscreen: boolean;
  widgets: DockWidgetFlags;
}

export interface AppSettings {
  autoExpireDays: number;
  pcNativeToast: boolean;
  autoSyncClipboard: boolean;
  launcherHotkey?: string;
  clipboardHotkey?: string;
  pasteFileHotkey?: string;
  pinImageHotkey?: string;
  topmostHotkey?: string;
  desktopPeekHotkey?: string;
  dock?: DockSettings;
  pushUrl: string;
  pushType: 'auto' | 'bark' | 'ntfy';
  githubMirror: string;
  useMirror: boolean;
}

export interface MediaCapabilities {
  ffmpegAvailable: boolean;
  formats: ('mp3' | 'm4a' | 'wav')[];
  features?: ('audio' | 'video-compress' | 'gif')[];
}

export interface MediaExtractResult {
  id: string;
  fileName: string;
  format: 'mp3' | 'm4a' | 'wav' | 'mp4' | 'gif';
  kind?: 'file' | 'image';
  mimeType: string;
  size: number;
  downloadUrl: string;
}

export interface HotkeyStatus {
  launcherHotkey: string;
  launcherRegistered: boolean;
  clipboardHotkey: string;
  clipboardRegistered: boolean;
  pasteFileHotkey: string;
  pasteFileRegistered: boolean;
  pinImageHotkey: string;
  pinImageRegistered: boolean;
  topmostHotkey: string;
  topmostRegistered: boolean;
  desktopPeekHotkey: string;
  desktopPeekRegistered: boolean;
}

export interface LanAddress {
  name: string;
  ip: string;
  url: string;
  score: number;
  isLikelyVirtual: boolean;
}

export interface NetworkSnapshot {
  port: number;
  selectedUrl: string;
  selectedIp: string;
  addresses: LanAddress[];
  qrDataUrl: string | null;
}

export interface BootstrapPayload {
  eventVersion?: string;
  revision: number;
  reminders: Reminder[];
  waterLogs: Record<string, number>;
  clips: ClipItem[];
  software: SoftwareItem[];
  settings: AppSettings;
  network: NetworkSnapshot;
  serverDate: string;
}
