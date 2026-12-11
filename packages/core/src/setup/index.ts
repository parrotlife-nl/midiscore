/**
 * The shared setup model (Core spec §4.3): named combinations of ports and devices with what was measured on them.
 * One record in the `setups` namespace holds every setup and the current one, so all tools see the same list:
 * Timing writes the precision floor and MIDI round trip, Practice the audio output latency, and every live tool
 * reads them and the device assignments. A record of another schema version is refused, never migrated.
 */
import { schemaProblems } from '../profiles/schema';
import { serialQueue } from '../storage/serial';
import { storeGet, storePut } from '../storage/store';

export const SETUPS_SCHEMA_VERSION = 1;

/** A MIDI port as the browser named it when the setup was saved. */
export interface PortRef {
  id: string;
  name: string;
}

/** Precision floor from the self-test, in ms. */
export interface SetupFloor {
  inputMs: number;
  outputMs?: number;
}

/** One device in a setup. */
export interface DeviceAssignment {
  /** The user's name for this unit, unique within the setup. */
  alias: string;
  /** Device profile id. */
  profile: string;
  /** The output port that reaches it. */
  port?: PortRef;
  /** MIDI channel as the device shows it, 1–16. */
  channel: number;
  /** Overrides the profile's polyphony. */
  polyphony?: number;
}

export interface Setup {
  id: string;
  name: string;
  description: string;
  /** Ports by role: `input`, `output`, and any role a tool adds (Timing's `inputB`). */
  ports: Partial<Record<string, PortRef>>;
  /** Browser and major version, as "Chrome 131". */
  browser: string;
  os: string;
  floor?: SetupFloor;
  /** Median MIDI round trip, measured in Timing. */
  roundTripMs?: number;
  /** Audio output latency, calibrated in Practice's tap test. */
  audioLatencyMs?: number;
  devices: DeviceAssignment[];
  /** ISO 8601 time it was created. */
  created: string;
}

interface SetupsRecord {
  app: 'miditools';
  kind: 'setups';
  schemaVersion: typeof SETUPS_SCHEMA_VERSION;
  current?: string;
  setups: Setup[];
}

/** Why setups could not be read or saved, in plain words; `problems` lists what is wrong. */
export class SetupError extends Error {
  constructor(message: string, readonly problems: string[] = []) {
    super(message);
    this.name = 'SetupError';
  }
}

const NS = 'setups';
const KEY = 'setups';
const DAMAGED = 'The saved setups are damaged and cannot be read. Delete the setups in the storage view to start again.';
const serial = serialQueue('miditools-setups');

/** Schema findings plus what a schema cannot say: unique ids and aliases, a current id that exists. */
function problemsOf(value: unknown): string[] {
  const problems = schemaProblems(value, 'setups.schema.json');
  if (problems.length) return problems;
  const rec = value as SetupsRecord;
  for (const s of rec.setups) {
    const seen = new Set<string>();
    for (const d of s.devices) {
      if (seen.has(d.alias)) problems.push(`setup "${s.name}": two devices are called "${d.alias}"`);
      seen.add(d.alias);
    }
  }
  if (new Set(rec.setups.map((s) => s.id)).size !== rec.setups.length) problems.push('two setups share an id');
  if (rec.current && !rec.setups.some((s) => s.id === rec.current)) problems.push(`the current setup ${rec.current} does not exist`);
  return problems;
}

async function read(): Promise<SetupsRecord> {
  const text = await storeGet(NS, KEY);
  if (text === undefined) return { app: 'miditools', kind: 'setups', schemaVersion: SETUPS_SCHEMA_VERSION, setups: [] };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new SetupError(DAMAGED);
  }
  const v = (value as { schemaVersion?: unknown } | null)?.schemaVersion;
  if (v !== SETUPS_SCHEMA_VERSION) {
    throw new SetupError(`The saved setups were made by another version of Miditools (setups schema version ${String(v)}); this version reads version ${SETUPS_SCHEMA_VERSION} only. Delete the setups in the storage view to start again.`);
  }
  const problems = problemsOf(value);
  if (problems.length) throw new SetupError(DAMAGED, problems);
  return value as SetupsRecord;
}

/** Checks the record before writing, so a caller's mistake (a duplicate alias, channel 17) never reaches storage. */
async function write(rec: SetupsRecord, change: SetupChange): Promise<void> {
  const problems = problemsOf(rec);
  if (problems.length) throw new SetupError(`This setup cannot be saved: ${problems.join('; ')}.`, problems);
  await storePut(NS, KEY, JSON.stringify(rec));
  announce(change);
}

const copy = <T>(v: T): T => structuredClone(v);

/** Every setup, oldest first, and the id of the current one. */
export async function listSetups(): Promise<{ setups: Setup[]; current: string | null }> {
  const rec = await read();
  return { setups: copy(rec.setups), current: rec.current ?? null };
}

/** The current setup, or null when none is chosen. */
export async function currentSetup(): Promise<Setup | null> {
  const rec = await read();
  return copy(rec.setups.find((s) => s.id === rec.current) ?? null);
}

/** One setup, or null when there is none with this id. */
export async function getSetup(id: string): Promise<Setup | null> {
  return copy((await read()).setups.find((s) => s.id === id) ?? null);
}

/** A new setup for this browser, not saved yet. */
export function newSetup(name: string, ua = typeof navigator === 'undefined' ? '' : navigator.userAgent): Setup {
  return { id: crypto.randomUUID(), name: name.trim(), description: '', ports: {}, browser: browserName(ua), os: osName(ua), devices: [], created: new Date().toISOString() };
}

/** Adds the setup or replaces the one with its id. With `makeCurrent`, it becomes the current setup. */
export function saveSetup(setup: Setup, opts: { makeCurrent?: boolean } = {}): Promise<Setup> {
  return serial(async () => {
    const rec = await read();
    const saved = copy(setup);
    const at = rec.setups.findIndex((s) => s.id === setup.id);
    if (at < 0) rec.setups.push(saved);
    else rec.setups[at] = saved;
    if (opts.makeCurrent) rec.current = setup.id;
    await write(rec, { type: 'save', id: setup.id });
    return copy(saved);
  });
}

/** Makes the setup with this id the current one; null clears the choice. Refuses an id that is not saved. */
export function setCurrentSetup(id: string | null): Promise<void> {
  return serial(async () => {
    const rec = await read();
    if (id !== null && !rec.setups.some((s) => s.id === id)) throw new SetupError('That setup no longer exists.');
    if (id === null) delete rec.current;
    else rec.current = id;
    await write(rec, { type: 'current', id });
  });
}

/** Deletes a setup; an id that is not there is not an error. Deleting the current setup leaves none current. */
export function removeSetup(id: string): Promise<void> {
  return serial(async () => {
    const rec = await read();
    const setups = rec.setups.filter((s) => s.id !== id);
    if (setups.length === rec.setups.length) return;
    const next: SetupsRecord = { ...rec, setups };
    if (rec.current === id) delete next.current;
    await write(next, { type: 'remove', id });
  });
}

/**
 * Changes one saved setup under the lock and returns it; null when it no longer exists. For measurements, which may
 * arrive while another tab edits the list: `updateSetup(id, (s) => { s.roundTripMs = 4.2; })`.
 */
export function updateSetup(id: string, change: (s: Setup) => void): Promise<Setup | null> {
  return serial(async () => {
    const rec = await read();
    const s = rec.setups.find((x) => x.id === id);
    if (!s) return null;
    change(s);
    await write(rec, { type: 'save', id });
    return copy(s);
  });
}

/** "Chrome 131", "Firefox 133", "Edge 131": the name a setup stores. */
export function browserName(ua: string): string {
  const rules: [RegExp, string][] = [
    [/Edg\/(\d+)/, 'Edge'],
    [/OPR\/(\d+)/, 'Opera'],
    [/Firefox\/(\d+)/, 'Firefox'],
    [/Chrome\/(\d+)/, 'Chrome'],
    [/Version\/(\d+).*Safari/, 'Safari'],
  ];
  for (const [re, name] of rules) {
    const m = re.exec(ua);
    if (m) return `${name} ${m[1]}`;
  }
  return 'Unknown browser';
}

export function osName(ua: string): string {
  if (/Windows/.test(ua)) return 'Windows';
  if (/iPhone|iPad/.test(ua)) return 'iOS';
  if (/Mac OS X/.test(ua)) return 'macOS';
  if (/Android/.test(ua)) return 'Android';
  if (/Linux/.test(ua)) return 'Linux';
  return 'Unknown OS';
}

// Change notification, as for the shelf: listeners in this tab directly, other tabs over a BroadcastChannel (which
// never delivers a message back to the object that posted it, so nobody is told twice).
export type SetupChange = { type: 'save' | 'remove'; id: string } | { type: 'current'; id: string | null };
const listeners = new Set<(c: SetupChange) => void>();
let channel: BroadcastChannel | null | undefined;
function getChannel(): BroadcastChannel | null {
  if (channel === undefined) {
    channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('miditools-setups') : null;
    channel?.addEventListener('message', (e: MessageEvent<SetupChange>) => listeners.forEach((fn) => fn(e.data)));
  }
  return channel;
}
function announce(change: SetupChange): void {
  listeners.forEach((fn) => fn(change));
  getChannel()?.postMessage(change);
}

/** Calls `fn` whenever the setups change, in this tab or another; returns the unsubscribe function. */
export function onSetupChange(fn: (change: SetupChange) => void): () => void {
  getChannel();
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
