/**
 * The site's browser storage (Core spec §4.7): one IndexedDB database for every tool, one namespace per tool.
 *
 * All records live in a single object store under the array key [namespace, key]. One store rather than an object
 * store per tool, because adding an object store needs a database version upgrade that every open tab must agree on;
 * with array keys a new tool needs no upgrade, and a namespace's records are one key range (listing, deleting and
 * measuring a tool's space stay cheap). Values are strings (JSON text); each caller puts its own schemaVersion in
 * its records and refuses other versions.
 */

export const STORAGE_DB = 'miditools';
const STORE = 'records';
const DB_VERSION = 1;

/** One namespace per tool, plus the shared shelf. */
export type StorageNamespace = 'score' | 'analyzer' | 'practice' | 'timing' | 'librarian' | 'toolbox' | 'profiles' | 'shelf';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(STORAGE_DB, DB_VERSION);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function run<T>(mode: IDBTransactionMode, op: (store: IDBObjectStore) => IDBRequest | null): Promise<T> {
  const conn = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = conn.transaction(STORE, mode);
      const req = op(tx.objectStore(STORE));
      tx.oncomplete = () => resolve((req?.result ?? undefined) as T);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    conn.close();
  }
}

/** The key range of one namespace: [ns] sorts before every [ns, key], and [ns, []] after (arrays sort after strings). */
const range = (ns: StorageNamespace) => IDBKeyRange.bound([ns], [ns, []]);

/** Store a string; rejects when storage is unavailable (private mode). */
export async function storePut(ns: StorageNamespace, key: string, value: string): Promise<void> {
  await run('readwrite', (s) => s.put(value, [ns, key]));
}

/** Read a string, undefined when absent; rejects when storage is unavailable. */
export function storeGet(ns: StorageNamespace, key: string): Promise<string | undefined> {
  return run('readonly', (s) => s.get([ns, key]));
}

/** Remove a key; removing an absent key is not an error. */
export async function storeDelete(ns: StorageNamespace, key: string): Promise<void> {
  await run('readwrite', (s) => s.delete([ns, key]));
}

/** The keys of one namespace, in sort order. */
export async function storeKeys(ns: StorageNamespace): Promise<string[]> {
  const keys = await run<IDBValidKey[]>('readonly', (s) => s.getAllKeys(range(ns)));
  return keys.map((k) => (k as [string, string])[1]);
}
