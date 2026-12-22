import type { TreeResult } from './github';

/* ---------- File contents: IndexedDB, keyed by blob SHA ---------- */

const DB_NAME = 'showote';
const STORE = 'blobs';
let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const req = fn(db.transaction(STORE, mode).objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }),
  );
}

export async function getBlob(sha: string): Promise<ArrayBuffer | undefined> {
  try {
    return await tx<ArrayBuffer | undefined>('readonly', (s) => s.get(sha));
  } catch {
    return undefined;
  }
}

export async function putBlob(sha: string, data: ArrayBuffer): Promise<void> {
  try {
    await tx('readwrite', (s) => s.put(data, sha));
  } catch {
    /* storage full or unavailable: the app still works online */
  }
}

export async function clearBlobs(): Promise<void> {
  await tx('readwrite', (s) => s.clear());
}

/* ---------- File list (tree): localStorage ---------- */

const treeKey = (repoKey: string) => `showote.tree.${repoKey}`;

export function loadTree(repoKey: string): TreeResult | null {
  try {
    return JSON.parse(localStorage.getItem(treeKey(repoKey)) || 'null');
  } catch {
    return null;
  }
}

export function saveTree(repoKey: string, tree: TreeResult): void {
  try {
    localStorage.setItem(treeKey(repoKey), JSON.stringify(tree));
  } catch {
    /* ignore quota errors */
  }
}

export function clearTrees(): void {
  for (const k of Object.keys(localStorage)) if (k.startsWith('showote.tree.')) localStorage.removeItem(k);
}

/* ---------- Small UI state ---------- */

const RECENT_KEY = 'showote.recent';
const OPEN_KEY = 'showote.openFolders';

export function getRecent(): string[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
  } catch {
    return [];
  }
}

export function pushRecent(path: string): void {
  const list = [path, ...getRecent().filter((p) => p !== path)].slice(0, 12);
  localStorage.setItem(RECENT_KEY, JSON.stringify(list));
}

export function clearRecent(): void {
  localStorage.removeItem(RECENT_KEY);
}

export function getOpenFolders(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(OPEN_KEY) || '[]'));
  } catch {
    return new Set();
  }
}

export function setFolderOpen(path: string, open: boolean): void {
  const s = getOpenFolders();
  if (open) s.add(path);
  else s.delete(path);
  localStorage.setItem(OPEN_KEY, JSON.stringify([...s]));
}
