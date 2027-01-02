// Small IndexedDB wrapper. It remembers settings, the save folder and the text
// of open tabs, so nothing typed is lost if a file cannot be written yet.

import { revive } from './app';

const STORES = ['kv', 'tabs', 'pictures'] as const;
type Store = (typeof STORES)[number];

let opening: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('papyrash', 2);
    req.onupgradeneeded = () => STORES.forEach((s) => req.result.objectStoreNames.contains(s) || req.result.createObjectStore(s));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return opening;
}

async function run<T>(store: Store, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const tx = (await open()).transaction(store, mode);
  const req = fn(tx.objectStore(store));
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export const dbGet = <T>(store: Store, key: string) => run<T | undefined>(store, 'readonly', (s) => s.get(key)).then(revive);
export const dbAll = <T>(store: Store) => run<T[]>(store, 'readonly', (s) => s.getAll()).then(revive);
export const dbKeys = (store: Store) => run(store, 'readonly', (s) => s.getAllKeys()) as Promise<string[]>;
export const dbSet = (store: Store, key: string, value: unknown) => run(store, 'readwrite', (s) => s.put(value, key));
export const dbDel = (store: Store, key: string) => run(store, 'readwrite', (s) => s.delete(key));
