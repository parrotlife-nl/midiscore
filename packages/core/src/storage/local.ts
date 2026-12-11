/** Browser storage helpers: one IndexedDB object store as a string key-value store, and file downloads. */

function open(db: string, store: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(db, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(store);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

/** Store a string; rejects when storage is unavailable (private mode). */
export async function storePut(db: string, store: string, key: string, value: string): Promise<void> {
  const conn = await open(db, store);
  await new Promise<void>((resolve, reject) => {
    const tx = conn.transaction(store, 'readwrite');
    tx.objectStore(store).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  conn.close();
}

/** Read a string, undefined when absent; rejects when storage is unavailable. */
export async function storeGet(db: string, store: string, key: string): Promise<string | undefined> {
  const conn = await open(db, store);
  const value = await new Promise<string | undefined>((resolve, reject) => {
    const tx = conn.transaction(store, 'readonly');
    const r = tx.objectStore(store).get(key);
    r.onsuccess = () => resolve(r.result as string | undefined);
    r.onerror = () => reject(r.error);
  });
  conn.close();
  return value;
}

/** Remove a key (nothing happens when it is absent); rejects when storage is unavailable. */
export async function storeDelete(db: string, store: string, key: string): Promise<void> {
  const conn = await open(db, store);
  await new Promise<void>((resolve, reject) => {
    const tx = conn.transaction(store, 'readwrite');
    tx.objectStore(store).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  conn.close();
}

/** Every key in the store, in key order; rejects when storage is unavailable. */
export async function storeKeys(db: string, store: string): Promise<string[]> {
  const conn = await open(db, store);
  const keys = await new Promise<string[]>((resolve, reject) => {
    const tx = conn.transaction(store, 'readonly');
    const r = tx.objectStore(store).getAllKeys();
    r.onsuccess = () => resolve(r.result.map(String));
    r.onerror = () => reject(r.error);
  });
  conn.close();
  return keys;
}

export function download(data: Blob | Uint8Array | string, name: string, type: string) {
  const blob = data instanceof Blob ? data : new Blob([data as BlobPart], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export const safeName = (s: string) => (s.trim() || 'Untitled').replace(/[\\/:*?"<>|]+/g, '-').slice(0, 80);
