import { normalizeSettings } from '../../server/defaults.mjs';
import type { AppSettings, ClipItem } from '../types';

export type ClipEdit = Partial<Pick<ClipItem, 'text' | 'pinned'>> | null;
export interface Changes {
  settings?: Partial<AppSettings>;
  clips: Record<string, ClipEdit>;
}
const KEY = 'lazybox.library.changes.v1';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function loadChanges(): Changes {
  try {
    const data = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (isPlainObject(data?.clips)) {
      const clips: Record<string, ClipEdit> = {};
      for (const [id, value] of Object.entries(data.clips)) {
        if (id in Object.prototype) continue;
        if (value === null) {
          clips[id] = null;
        } else if (isPlainObject(value)) {
          const edit: NonNullable<ClipEdit> = {};
          if (typeof value.text === 'string') edit.text = value.text;
          if (typeof value.pinned === 'boolean') edit.pinned = value.pinned;
          if (Object.keys(edit).length > 0) clips[id] = edit;
        }
      }
      const settings = isPlainObject(data.settings) ? (data.settings as Partial<AppSettings>) : undefined;
      return settings ? { settings, clips } : { clips };
    }
  } catch { /* empty on first use */ }
  return { clips: {} };
}

export function hasPendingChanges(changes: Changes): boolean {
  return Boolean(changes.settings) || Object.keys(changes.clips).length > 0;
}

export function editClips(changes: Changes, ids: string[], edit: ClipEdit) {
  for (const id of ids) {
    if (id in Object.prototype || (Object.hasOwn(changes.clips, id) && changes.clips[id] === null)) continue;
    changes.clips[id] = edit && {
      ...(Object.hasOwn(changes.clips, id) ? changes.clips[id] : undefined),
      ...edit,
    };
  }
  save(changes);
}

export function editSettings(changes: Changes, patch: Partial<AppSettings>) {
  const next: Partial<AppSettings> = { ...changes.settings, ...patch };
  if (patch.dock) {
    const prevDock = changes.settings?.dock;
    next.dock = {
      ...(prevDock || {}),
      ...patch.dock,
      ...(prevDock?.widgets || patch.dock.widgets
        ? { widgets: { ...(prevDock?.widgets || {}), ...(patch.dock.widgets || {}) } }
        : {}),
    } as AppSettings['dock'];
  }
  changes.settings = next;
  save(changes);
}

function save(changes: Changes) {
  const value = JSON.stringify(changes);
  try { localStorage.setItem(KEY, value); }
  catch {
    localStorage.removeItem('lazybox.offline.state.v1');
    localStorage.setItem(KEY, value);
  }
}

export function projectSettings(base: AppSettings, changes: Changes): AppSettings {
  if (!changes.settings) return base;
  return normalizeSettings(changes.settings, base as Parameters<typeof normalizeSettings>[1]) as AppSettings;
}

export function projectClips(items: ClipItem[], changes: Changes) {
  return items
    .filter((c) => !(Object.hasOwn(changes.clips, c.id) && changes.clips[c.id] === null))
    .map((c) => {
      const edit = Object.hasOwn(changes.clips, c.id) ? changes.clips[c.id] : undefined;
      return edit ? { ...c, ...edit } : c;
    });
}

// A response only acknowledges the exact object that was sent. Keep later
// user edits, including a deletion made while a pin request was in flight.
export async function flushChanges(
  changes: Changes,
  api: {
    updateSettings: (patch: Partial<AppSettings>) => Promise<{ settings?: AppSettings } | unknown>;
    updateClip: (id: string, edit: NonNullable<ClipEdit>) => Promise<unknown>;
    deleteClip: (id: string) => Promise<unknown>;
  },
  shouldStop: () => boolean = () => false
) {
  let settingsUpdated = false;
  let clipsUpdated = false;
  let latestSettings: AppSettings | undefined;
  let dirty = false;

  try {
    while (!shouldStop() && hasPendingChanges(changes)) {
      const settings = changes.settings;
      if (settings) {
        const res = await api.updateSettings(settings);
        if (shouldStop()) break;
        if (res && typeof res === 'object' && 'settings' in res && res.settings) {
          latestSettings = res.settings as AppSettings;
        }
        if (settings === changes.settings) {
          delete changes.settings;
          dirty = true;
        }
        settingsUpdated = true;
        save(changes);
        dirty = false;
      }
      for (const [id, edit] of Object.entries(changes.clips)) {
        if (shouldStop()) break;
        if (!Object.hasOwn(changes.clips, id) || changes.clips[id] !== edit) continue;
        try {
          if (edit) await api.updateClip(id, edit);
          else await api.deleteClip(id);
        } catch (error) {
          if ((error as { status?: number }).status !== 404) throw error;
        }
        if (shouldStop()) break;
        if (edit === changes.clips[id]) {
          delete changes.clips[id];
          dirty = true;
        }
        clipsUpdated = true;
        save(changes);
        dirty = false;
      }
    }
  } finally {
    if (dirty) save(changes);
  }

  return {
    changed: settingsUpdated || clipsUpdated,
    settingsUpdated,
    clipsUpdated,
    latestSettings,
  };
}
