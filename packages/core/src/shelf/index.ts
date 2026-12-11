/**
 * The shared shelf (Core spec §4.7): MIDI files any tool can put on and any tool can open.
 *
 * Storage, in namespace 'shelf': one index record (key 'index') with every entry's metadata, and one record per file
 * (key 'file:<id>') with the bytes base64-encoded, because storage values are strings. Listing reads the index only,
 * so it stays one small read however large the files are. Writes put the file before the index entry and removals
 * drop the entry before the file, so an interruption can leave an unlisted file record but never a listed entry
 * without its bytes.
 */
import { storeDelete, storeGet, storeKeys, storePut } from '../storage/store';
import { schemaProblems } from '../profiles/schema';

export const SHELF_SCHEMA_VERSION = 1;

/** The tools that put files on the shelf. */
export type ShelfSource = 'analyzer' | 'score' | 'practice' | 'toolbox' | 'librarian';
export const SHELF_SOURCES: readonly ShelfSource[] = ['analyzer', 'score', 'practice', 'toolbox', 'librarian'];

export interface ShelfDevice {
  /** Device profile id. */
  profile: string;
  /** The user's name for this unit. */
  alias?: string;
}

export interface ShelfEntry {
  id: string;
  name: string;
  source: ShelfSource;
  /** ISO 8601 time it was put on the shelf. */
  added: string;
  /** File size. */
  bytes: number;
  /** Track count from the file header. */
  tracks?: number;
  /** Librarian files: the device the file belongs to. */
  device?: ShelfDevice;
  /** Librarian files: the slot on that device; only together with device. */
  slot?: string;
  note?: string;
}

export interface ShelfPut {
  name: string;
  source: ShelfSource;
  data: Uint8Array;
  device?: ShelfDevice;
  slot?: string;
  note?: string;
}

export type ShelfChange = { type: 'put' | 'rename' | 'remove'; id: string };

/** Thrown for refused input and for shelf records this version can't read; the message is for the user. */
export class ShelfError extends Error {
  constructor(message: string, readonly problems: string[] = []) {
    super(problems.length ? `${message}\n  ${problems.join('\n  ')}` : message);
    this.name = 'ShelfError';
  }
}

interface ShelfIndex {
  app: 'miditools';
  kind: 'shelf-index';
  schemaVersion: number;
  entries: ShelfEntry[];
}

interface ShelfFile {
  schemaVersion: number;
  id: string;
  data: string;
}

const INDEX = 'index';
const fileKey = (id: string) => `file:${id}`;

const versionError = (what: string, v: unknown) =>
  new ShelfError(`The shelf's ${what} was saved by another version of Miditools (shelf schema version ${String(v)}); this version reads version ${SHELF_SCHEMA_VERSION} only. Clear the shelf in the storage view to use it again.`);

async function readIndex(): Promise<ShelfIndex> {
  const text = await storeGet('shelf', INDEX);
  if (text === undefined) return { app: 'miditools', kind: 'shelf-index', schemaVersion: SHELF_SCHEMA_VERSION, entries: [] };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ShelfError('The shelf index in browser storage is damaged and cannot be read. Clear the shelf in the storage view to use it again.');
  }
  const v = (value as { schemaVersion?: unknown } | null)?.schemaVersion;
  if (v !== SHELF_SCHEMA_VERSION) throw versionError('index', v);
  const problems = schemaProblems(value, 'shelf.schema.json');
  if (problems.length) throw new ShelfError('The shelf index in browser storage is damaged and cannot be read.', problems);
  return value as ShelfIndex;
}

const writeIndex = (index: ShelfIndex) => storePut('shelf', INDEX, JSON.stringify(index));

// Index updates are read-modify-write. Chaining them keeps two calls in one tab from overwriting each other; a Web
// Lock around each does the same across tabs, which share the database. Where the browser has no Web Locks only the
// in-tab chain applies.
const LOCK = 'miditools-shelf-index';
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(op: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  const locked = locks ? () => locks.request(LOCK, op) as Promise<T> : op;
  const next = queue.then(locked, locked);
  queue = next.catch(() => undefined);
  return next;
}

/** Standard MIDI File check: an MThd chunk of at least 6 bytes, format 0–2. Returns the track count. */
function midiTracks(data: Uint8Array): number {
  const tag = String.fromCharCode(...data.subarray(0, 4));
  if (data.length < 14 || tag !== 'MThd') throw new ShelfError('Only MIDI files can go on the shelf; this data is not a Standard MIDI File.');
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const length = view.getUint32(4);
  const format = view.getUint16(8);
  if (length < 6 || format > 2) throw new ShelfError('Only MIDI files can go on the shelf; this file has a broken MIDI header.');
  return view.getUint16(10);
}

function toBase64(data: Uint8Array): string {
  let s = '';
  // Chunked: String.fromCharCode with a whole file as arguments overflows the call stack.
  for (let i = 0; i < data.length; i += 0x8000) s += String.fromCharCode(...data.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(text: string): Uint8Array {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

function checkMeta(e: Omit<ShelfEntry, 'id' | 'added' | 'bytes'>): void {
  const problems = schemaProblems(
    { app: 'miditools', kind: 'shelf-index', schemaVersion: SHELF_SCHEMA_VERSION, entries: [{ ...e, id: 'x', added: new Date().toISOString(), bytes: 0 }] },
    'shelf.schema.json',
  ).map((p) => p.replace('/entries[0]/', ''));
  if (e.slot !== undefined && !e.device) problems.push('slot: only together with device');
  if (problems.length) throw new ShelfError('This file cannot go on the shelf.', problems);
}

/** Put a MIDI file on the shelf; refuses data that is not a Standard MIDI File. */
export async function shelfPut(input: ShelfPut): Promise<ShelfEntry> {
  const tracks = midiTracks(input.data);
  const meta = {
    name: input.name.trim(),
    source: input.source,
    tracks,
    ...(input.device && { device: { ...input.device } }),
    ...(input.slot !== undefined && { slot: input.slot }),
    ...(input.note !== undefined && { note: input.note }),
  };
  checkMeta(meta);
  return serial(async () => {
    const index = await readIndex();
    const entry: ShelfEntry = { id: crypto.randomUUID(), added: new Date().toISOString(), bytes: input.data.length, ...meta };
    const file: ShelfFile = { schemaVersion: SHELF_SCHEMA_VERSION, id: entry.id, data: toBase64(input.data) };
    await storePut('shelf', fileKey(entry.id), JSON.stringify(file));
    index.entries.push(entry);
    await writeIndex(index);
    announce({ type: 'put', id: entry.id });
    return entry;
  });
}

/** Every entry, newest first; file bytes are not loaded. */
export async function shelfList(): Promise<ShelfEntry[]> {
  const { entries } = await serial(sweep);
  // The index is in the order files were put on; reversing first keeps that order for equal times.
  return entries.slice().reverse().sort((a, b) => (a.added < b.added ? 1 : a.added > b.added ? -1 : 0));
}

/**
 * Deletes file records the index does not list: a put interrupted between writing the file and the index, or a
 * remove between dropping the entry and the file. Runs under the index lock, so a put in progress (file written,
 * entry not yet) is never swept.
 */
async function sweep(): Promise<ShelfIndex> {
  const index = await readIndex();
  const listed = new Set(index.entries.map((e) => fileKey(e.id)));
  for (const key of await storeKeys('shelf')) if (key.startsWith('file:') && !listed.has(key)) await storeDelete('shelf', key);
  return index;
}

/** An entry with its file bytes; null when it is not on the shelf. */
export async function shelfOpen(id: string): Promise<{ entry: ShelfEntry; data: Uint8Array } | null> {
  const entry = (await readIndex()).entries.find((e) => e.id === id);
  if (!entry) return null;
  const text = await storeGet('shelf', fileKey(id));
  if (text === undefined) return null;
  const damaged = () => new ShelfError(`The shelf's copy of "${entry.name}" is damaged and cannot be opened. Remove it from the shelf and put the file on again.`);
  let file: ShelfFile;
  try {
    file = JSON.parse(text) as ShelfFile;
  } catch {
    throw damaged();
  }
  if (file?.schemaVersion !== SHELF_SCHEMA_VERSION) throw versionError(`file "${entry.name}"`, file?.schemaVersion);
  if (typeof file.data !== 'string') throw damaged();
  try {
    return { entry, data: fromBase64(file.data) };
  } catch {
    throw damaged();
  }
}

/** Take a file off the shelf; an id that is not there is not an error. */
export function shelfRemove(id: string): Promise<void> {
  return serial(async () => {
    const index = await readIndex();
    const entries = index.entries.filter((e) => e.id !== id);
    if (entries.length !== index.entries.length) await writeIndex({ ...index, entries });
    await storeDelete('shelf', fileKey(id));
    announce({ type: 'remove', id });
  });
}

/** Rename an entry; returns it, or null when it is not on the shelf. */
export function shelfRename(id: string, name: string): Promise<ShelfEntry | null> {
  const trimmed = name.trim();
  if (!trimmed) return Promise.reject(new ShelfError('A shelf entry needs a name.'));
  return serial(async () => {
    const index = await readIndex();
    const entry = index.entries.find((e) => e.id === id);
    if (!entry) return null;
    entry.name = trimmed;
    await writeIndex(index);
    announce({ type: 'rename', id });
    return entry;
  });
}

// Change notification: listeners in this tab are called directly; other tabs hear it on a BroadcastChannel, which
// never delivers a message back to the channel object that posted it, so nobody is told twice.
const CHANNEL = 'miditools-shelf';
const listeners = new Set<(c: ShelfChange) => void>();
let channel: BroadcastChannel | null | undefined;

function getChannel(): BroadcastChannel | null {
  if (channel === undefined) {
    channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL) : null;
    // Node (tests) would otherwise keep the process alive for an open channel.
    (channel as unknown as { unref?: () => void } | null)?.unref?.();
    if (channel) channel.onmessage = (ev: MessageEvent<ShelfChange>) => notify(ev.data);
  }
  return channel;
}

function notify(change: ShelfChange): void {
  for (const fn of [...listeners]) {
    try {
      fn(change);
    } catch (e) {
      console.error(e);
    }
  }
}

function announce(change: ShelfChange): void {
  notify(change);
  getChannel()?.postMessage(change);
}

/** Call `fn` whenever the shelf changes, in this tab or another; returns the unsubscribe function. */
export function onShelfChange(fn: (change: ShelfChange) => void): () => void {
  getChannel();
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
