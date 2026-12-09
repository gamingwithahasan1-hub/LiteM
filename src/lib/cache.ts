import { isLowMemoryDevice } from './api';

const DB_NAME = 'litem_cache_v1';
const STORE_NAME = 'entries';
const PREF_AUTO_CLEAN_KEY = 'litem_auto_clean_v1';
const PREF_MAX_ENTRIES_KEY = 'litem_max_cache_v1';

function getMaxMemEntries(): number {
  return isLowMemoryDevice() ? 16 : 48;
}

function getDefaultDiskEntries(): number {
  return isLowMemoryDevice() ? 25 : 100;
}

interface CacheEntry<T> {
  key: string;
  value: T;
  expiresAt: number;
  touchedAt: number;
}

const memCache = new Map<string, CacheEntry<unknown>>();
let dbPromise: Promise<IDBDatabase | null> | null = null;

export function getAutoCleanConfig(): { enabled: boolean; maxDiskEntries: number } {
  const fallbackDisk = getDefaultDiskEntries();
  try {
    const enabledRaw = localStorage.getItem(PREF_AUTO_CLEAN_KEY);
    const maxRaw = localStorage.getItem(PREF_MAX_ENTRIES_KEY);
    const enabled = enabledRaw === null ? true : enabledRaw === 'true';
    const parsedMax = Number(maxRaw);
    const maxDiskEntries =
      parsedMax === 25 || parsedMax === 50 || parsedMax === 100 || parsedMax === 160
        ? parsedMax
        : fallbackDisk;
    return { enabled, maxDiskEntries };
  } catch {
    return { enabled: true, maxDiskEntries: fallbackDisk };
  }
}

export function setAutoCleanConfig(enabled: boolean, maxDiskEntries: number): void {
  try {
    localStorage.setItem(PREF_AUTO_CLEAN_KEY, String(enabled));
    localStorage.setItem(PREF_MAX_ENTRIES_KEY, String(maxDiskEntries));
  } catch {
    // Ignore storage restriction
  }
}

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (!dbPromise) {
    dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME, { keyPath: 'key' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }
  return dbPromise;
}

export async function cacheGet<T>(key: string): Promise<T | null> {
  const now = Date.now();
  const memHit = memCache.get(key);
  if (memHit) {
    if (memHit.expiresAt > now) {
      memHit.touchedAt = now;
      return memHit.value as T;
    }
    memCache.delete(key);
  }

  const db = await openDb();
  if (!db) return null;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => {
        const record = req.result as CacheEntry<T> | undefined;
        if (!record || record.expiresAt <= now) {
          resolve(null);
          return;
        }
        if (memCache.size >= getMaxMemEntries()) {
          const oldest = memCache.keys().next().value;
          if (oldest) memCache.delete(oldest);
        }
        memCache.set(key, record);
        resolve(record.value);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function cacheSet<T>(key: string, value: T, ttlMs: number): Promise<void> {
  const now = Date.now();
  const entry: CacheEntry<T> = {
    key,
    value,
    expiresAt: now + ttlMs,
    touchedAt: now,
  };

  if (memCache.has(key)) memCache.delete(key);
  else if (memCache.size >= getMaxMemEntries()) {
    const oldest = memCache.keys().next().value;
    if (oldest) memCache.delete(oldest);
  }
  memCache.set(key, entry);

  const db = await openDb();
  if (!db) return;

  const { maxDiskEntries } = getAutoCleanConfig();

  try {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.put(entry);

    const countReq = store.count();
    countReq.onsuccess = () => {
      if (countReq.result > maxDiskEntries) {
        const cursorReq = store.openCursor();
        let oldestKey: IDBValidKey | null = null;
        let oldestTime = Infinity;
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (cursor) {
            const val = cursor.value as CacheEntry<unknown>;
            if (val.touchedAt < oldestTime) {
              oldestTime = val.touchedAt;
              oldestKey = cursor.key;
            }
            cursor.continue();
          } else if (oldestKey !== null) {
            store.delete(oldestKey);
          }
        };
      }
    };
  } catch {
    // Ignore storage quota errors gracefully
  }
}

export async function runAutoCacheSweep(aggressive = false): Promise<{
  removedCount: number;
  memoryItems: number;
  diskItems: number;
}> {
  const now = Date.now();
  let removed = 0;

  // Sweep expired items from memory first
  for (const [k, entry] of memCache.entries()) {
    if (entry.expiresAt <= now) {
      memCache.delete(k);
      removed += 1;
    }
  }

  // If aggressive boost requested, trim memory down to only the 10 most recent keys
  const memLimit = aggressive ? 8 : getMaxMemEntries();
  while (memCache.size > memLimit) {
    const oldest = memCache.keys().next().value;
    if (!oldest) break;
    memCache.delete(oldest);
    removed += 1;
  }

  const db = await openDb();
  if (!db) {
    return { removedCount: removed, memoryItems: memCache.size, diskItems: 0 };
  }

  const { maxDiskEntries } = getAutoCleanConfig();
  const targetDiskCap = aggressive ? Math.min(30, maxDiskEntries) : maxDiskEntries;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const entries: CacheEntry<unknown>[] = [];
      const cursorReq = store.openCursor();

      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor) {
          const record = cursor.value as CacheEntry<unknown>;
          if (!record || record.expiresAt <= now) {
            cursor.delete();
            removed += 1;
          } else {
            entries.push(record);
          }
          cursor.continue();
          return;
        }

        // Evict least-recently-touched entries if above target cap
        if (entries.length > targetDiskCap) {
          entries.sort((a, b) => a.touchedAt - b.touchedAt);
          const excess = entries.length - targetDiskCap;
          for (let i = 0; i < excess; i++) {
            store.delete(entries[i].key);
            removed += 1;
          }
        }
      };

      tx.oncomplete = async () => {
        const stats = await getCacheStats();
        resolve({ removedCount: removed, ...stats });
      };
      tx.onerror = () => {
        resolve({ removedCount: removed, memoryItems: memCache.size, diskItems: 0 });
      };
    } catch {
      resolve({ removedCount: removed, memoryItems: memCache.size, diskItems: 0 });
    }
  });
}

export async function getCacheStats(): Promise<{ memoryItems: number; diskItems: number }> {
  const db = await openDb();
  if (!db) return { memoryItems: memCache.size, diskItems: 0 };
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).count();
      req.onsuccess = () => resolve({ memoryItems: memCache.size, diskItems: req.result || 0 });
      req.onerror = () => resolve({ memoryItems: memCache.size, diskItems: 0 });
    } catch {
      resolve({ memoryItems: memCache.size, diskItems: 0 });
    }
  });
}

export async function cacheDelete(key: string): Promise<void> {
  memCache.delete(key);
  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(key);
  } catch {
    // Ignore
  }
}

export async function clearAllCache(): Promise<void> {
  memCache.clear();
  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).clear();
  } catch {
    // Ignore
  }
}
