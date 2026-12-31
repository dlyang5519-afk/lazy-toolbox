export interface OfflineQueuedClip {
  id: string;
  kind: 'text' | 'image' | 'file';
  text?: string;
  openOnPc?: boolean;
  fileName?: string;
  mimeType?: string;
  size: number;
  blob?: Blob;
  createdAt: number;
}

const DB_NAME = 'lazybox_offline_queue';
const STORE_NAME = 'pending_clips';
const MAX_QUEUED_FILE_BYTES = 30 * 1024 * 1024;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      return reject(new Error('IndexedDB unavailable'));
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open error'));
  });
}

function makeQueueId() {
  return `q_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

async function writeQueue(change: (store: IDBObjectStore) => void): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(tx.error || new Error('Queue write failed'));
      change(tx.objectStore(STORE_NAME));
    });
  } finally { db.close(); }
}

async function putItem(item: OfflineQueuedClip): Promise<OfflineQueuedClip> {
  await writeQueue(store => store.put(item));
  return item;
}

export async function enqueueOfflineText(text: string, openOnPc = false, id = makeQueueId()): Promise<OfflineQueuedClip> {
  const trimmed = text.trim();
  return putItem({
    id,
    kind: 'text',
    text: trimmed,
    openOnPc,
    size: trimmed.length,
    createdAt: Date.now(),
  });
}

export async function enqueueOfflineFile(file: File, id = makeQueueId()): Promise<OfflineQueuedClip> {
  if (file.size > MAX_QUEUED_FILE_BYTES) {
    throw new Error('离线暂存单文件最大 30MB');
  }
  const isImage =
    file.type.startsWith('image/') ||
    /\.(png|jpe?g|webp|gif|bmp|heic|heif|avif)$/i.test(file.name);
  return putItem({
    id,
    kind: isImage ? 'image' : 'file',
    fileName: file.name,
    mimeType: file.type || 'application/octet-stream',
    size: file.size,
    blob: file,
    createdAt: Date.now(),
  });
}

export async function listOfflineQueue(): Promise<OfflineQueuedClip[]> {
  try {
    const db = await openDb();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => {
        db.close();
        const items = (req.result as OfflineQueuedClip[]) || [];
        items.sort((a, b) => b.createdAt - a.createdAt);
        resolve(items);
      };
      req.onerror = tx.onabort = () => {
        db.close();
        resolve([]);
      };
    });
  } catch {
    return [];
  }
}

export async function removeOfflineQueueItem(id: string): Promise<boolean> {
  try {
    await writeQueue(store => store.delete(id));
    return true;
  } catch { return false; }
}

export async function flushOfflineQueue(
  senders: {
    sendText: (id: string, text: string, openOnPc?: boolean) => Promise<void>;
    sendFile: (id: string, blob: Blob, fileName: string) => Promise<void>;
  },
  shouldStop?: () => boolean
): Promise<{ flushed: number; failed: boolean }> {
  const items = await listOfflineQueue();
  if (items.length === 0) return { flushed: 0, failed: false };
  let flushed = 0;
  let failed = false;
  // Send oldest first to preserve chronological order
  for (const item of items.reverse()) {
    if (shouldStop?.()) break;
    try {
      if (item.kind === 'text' && item.text) {
        await senders.sendText(item.id, item.text, item.openOnPc);
      } else if (item.blob && item.fileName) {
        await senders.sendFile(item.id, item.blob, item.fileName);
      } else {
        failed = true;
        continue;
      }
      if (shouldStop?.()) break;
      if (!await removeOfflineQueueItem(item.id)) {
        failed = true;
        break;
      }
      flushed += 1;
    } catch {
      failed = true;
      break;
    }
  }
  return { flushed, failed };
}
