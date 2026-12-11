/**
 * A small in-memory IndexedDB, just enough for core's storage: open with an upgrade, one transaction at a time,
 * put/get/getAll/delete (key or range)/getAllKeys on an object store, IDBKeyRange.bound, and the IndexedDB key order for number, string
 * and array keys. Callbacks fire on a later microtask, as in a browser.
 */

type Key = number | string | Key[];

function cmp(a: Key, b: Key): number {
  const rank = (k: Key) => (typeof k === 'number' ? 0 : typeof k === 'string' ? 1 : 2);
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  if (typeof a === 'number') return a - (b as number);
  if (typeof a === 'string') return a < (b as string) ? -1 : a > (b as string) ? 1 : 0;
  const bb = b as Key[];
  for (let i = 0; i < Math.min(a.length, bb.length); i++) {
    const c = cmp(a[i]!, bb[i]!);
    if (c) return c;
  }
  return a.length - bb.length;
}

class FakeKeyRange {
  constructor(readonly lower: Key, readonly upper: Key) {}
  static bound(lower: Key, upper: Key) {
    return new FakeKeyRange(lower, upper);
  }
  includes(k: Key) {
    return cmp(this.lower, k) <= 0 && cmp(k, this.upper) <= 0;
  }
}

class FakeRequest<T = unknown> {
  result: T | undefined;
  error: Error | null = null;
  onsuccess: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onupgradeneeded: (() => void) | null = null;
}

type Records = Map<string, { key: Key; value: unknown }>;
const id = (k: Key) => JSON.stringify(k);

class FakeStore {
  constructor(private readonly records: Records, private readonly writable: boolean) {}
  private req<T>(f: () => T): FakeRequest<T> {
    const r = new FakeRequest<T>();
    r.result = f();
    return r;
  }
  private guard() {
    if (!this.writable) throw new Error('ReadOnlyError');
  }
  put(value: unknown, key: Key) {
    this.guard();
    return this.req(() => (this.records.set(id(key), { key: structuredClone(key), value: structuredClone(value) }), key));
  }
  get(key: Key) {
    return this.req(() => structuredClone(this.records.get(id(key))?.value));
  }
  delete(key: Key | FakeKeyRange) {
    this.guard();
    return this.req(() => {
      if (key instanceof FakeKeyRange) {
        for (const [k, r] of this.records) if (key.includes(r.key)) this.records.delete(k);
      } else this.records.delete(id(key));
      return undefined;
    });
  }
  getAll(range?: FakeKeyRange) {
    return this.req(() =>
      [...this.records.values()]
        .filter((r) => !range || range.includes(r.key))
        .sort((a, b) => cmp(a.key, b.key))
        .map((r) => structuredClone(r.value)),
    );
  }
  getAllKeys(range?: FakeKeyRange) {
    return this.req(() =>
      [...this.records.values()]
        .map((r) => r.key)
        .filter((k) => !range || range.includes(k))
        .sort(cmp),
    );
  }
}

class FakeTransaction {
  oncomplete: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  error: Error | null = null;
  constructor(private readonly store: FakeStore) {
    queueMicrotask(() => this.oncomplete?.());
  }
  objectStore() {
    return this.store;
  }
}

class FakeDatabase {
  closed = false;
  constructor(readonly stores: Map<string, Records>) {}
  createObjectStore(name: string) {
    this.stores.set(name, new Map());
  }
  transaction(name: string, mode: 'readonly' | 'readwrite' = 'readonly') {
    if (this.closed) throw new Error('InvalidStateError: database closed');
    const records = this.stores.get(name);
    if (!records) throw new Error(`NotFoundError: no object store ${name}`);
    return new FakeTransaction(new FakeStore(records, mode === 'readwrite'));
  }
  close() {
    this.closed = true;
  }
}

export class FakeIndexedDB {
  readonly databases = new Map<string, { version: number; stores: Map<string, Records> }>();
  /** Makes every open fail, as storage does in some private windows. */
  failOpen = false;
  open(name: string, version = 1) {
    const r = new FakeRequest<FakeDatabase>();
    queueMicrotask(() => {
      if (this.failOpen) {
        r.error = new Error('InvalidStateError: storage unavailable');
        r.onerror?.();
        return;
      }
      let db = this.databases.get(name);
      const upgrade = !db || db.version < version;
      if (!db) this.databases.set(name, (db = { version, stores: new Map() }));
      db.version = Math.max(db.version, version);
      r.result = new FakeDatabase(db.stores);
      if (upgrade) r.onupgradeneeded?.();
      r.onsuccess?.();
    });
    return r;
  }
}

/** Installs a fresh fake as the global indexedDB and IDBKeyRange; returns it for inspection. */
export function installFakeIndexedDB(): FakeIndexedDB {
  const fake = new FakeIndexedDB();
  Object.assign(globalThis, { indexedDB: fake, IDBKeyRange: FakeKeyRange });
  return fake;
}
