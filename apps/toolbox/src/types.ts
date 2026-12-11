/**
 * Shared contracts of the Toolbox: operations, recipes and history, on core's lossless file model.
 * Operations are pure (file in, file out, no browser APIs), so they run the same in the page, a worker and tests.
 */
import type { DeviceProfile, MidiFileModel } from '@miditools/core';

/** The lossless file model is core's (`readMidiFile`/`writeMidiFile`); every operation works on it. */
export type { Division, EventData, ExtraChunk, MidiFileModel, TEvent, Track } from '@miditools/core';

/** A file with its name (without `.mid`); operations that split produce several. */
export interface NamedFile {
  name: string;
  file: MidiFileModel;
}

/** Where an operation applies. Empty or missing fields mean "everything". */
export interface Scope {
  tracks?: number[];
  /** MIDI channels 0–15. */
  channels?: number[];
  /** Tick range, start inclusive, end exclusive. */
  range?: [number, number];
}

/** Simple per-step conditions for recipes (proposal §8). A step whose condition fails leaves the file unchanged. */
export interface Condition {
  /** Only tracks holding channel 10 notes, or named like a drum track. */
  drumTracks?: boolean;
  /** Only these channels, 1–16 as musicians count. */
  channel?: number;
  /** Only if the file is longer than this many bars. */
  longerThanBars?: number;
}

/** A user-facing option of an operation, for building its form and checking recipes. */
export type OptionSpec =
  | { key: string; label: string; type: 'number'; min?: number; max?: number; step?: number; unit?: string }
  | { key: string; label: string; type: 'select'; choices: [value: string, label: string][] }
  | { key: string; label: string; type: 'boolean' }
  | { key: string; label: string; type: 'text' }
  | { key: string; label: string; type: 'channels' }
  | { key: string; label: string; type: 'eventTypes' }
  /** A device profile id (`tr8s`, `gm` for General MIDI); `none` adds a "no device" choice (stored as ""). */
  | { key: string; label: string; type: 'device'; none?: string };

export type OpGroup = 'structure' | 'notes' | 'timing' | 'channels' | 'mapping' | 'device';

/** Option values as stored in recipes: plain JSON. */
export type Options = Record<string, unknown>;

export interface OpResult {
  /** One file for most operations; several for splits; none is allowed (an empty result is shown as such). */
  outputs: NamedFile[];
  /** What changed, in musician language with numbers: "42 notes moved, 3 stuck notes fixed". */
  summary: string;
  /** Number of things changed; 0 means the operation had nothing to do. */
  changed: number;
  warnings: string[];
  /** Report-only operations (Check for device): what was found, each with the step that fixes it. */
  findings?: Problem[];
}

/**
 * What a step may read besides its files: device profiles by id, loaded by the page or worker beforehand, so
 * operations stay pure. General MIDI (`gm`) is always available without it.
 */
export interface OpContext {
  profile(id: string): DeviceProfile | undefined;
}

export interface Operation {
  /** Stable id used in recipes, e.g. "transpose". */
  id: string;
  name: string;
  group: OpGroup;
  description: string;
  options: OptionSpec[];
  defaults: Options;
  /** Whether the operation honours a Scope (tracks, channels, range). */
  scoped: boolean;
  /** Pure: never mutates its input. Multi-input operations (merge, join) receive every input at once. */
  apply(inputs: NamedFile[], options: Options, scope?: Scope, ctx?: OpContext): OpResult;
  /** True for operations that combine several inputs into one (merge, join). */
  multiInput?: boolean;
}

/**
 * One step of a recipe or of a file's history: the operation id with its option values next to it, as in the
 * proposal's recipe example (`{ "op": "quantize", "grid": "1/16", "strength": 1 }`). An option value of `"?"` is a
 * variable asked at run time. Use `stepOptions()` to read the options alone.
 */
export interface Step {
  op: string;
  scope?: Scope;
  when?: Condition;
  /** Switched off: kept in the list, skipped when running. */
  off?: boolean;
  [option: string]: unknown;
}

const STEP_KEYS = new Set(['op', 'scope', 'when', 'off']);

/** The option values of a step, without its op, scope, condition and on/off flag. */
export function stepOptions(step: Step): Options {
  const out: Options = {};
  for (const [k, v] of Object.entries(step)) if (!STEP_KEYS.has(k)) out[k] = v;
  return out;
}

/** A `.mtrecipe` file, in the shared envelope (Core spec §5.2). */
export interface Recipe {
  app: 'miditools';
  kind: 'recipe';
  schemaVersion: 1;
  created: string;
  name: string;
  description?: string;
  steps: Step[];
  /** Output naming pattern, e.g. "{name}-{recipe}" or "{name}-ch{channel}". */
  naming?: string;
}

/** One track in a file's summary. */
export interface TrackSummary {
  index: number;
  name: string;
  /** Channels used by the track's channel events, 1–16 as musicians count. */
  channels: number[];
  notes: number;
  /** Event counts by `midi-file` event type, e.g. `{ noteOn: 120, controller: 40, trackName: 1 }`. */
  events: Record<string, number>;
}

/** What the inspector shows for a file (proposal §6). */
export interface Summary {
  name: string;
  format: 0 | 1 | 2;
  /** Ticks per quarter; 480 for an SMPTE file (see `warnings`). */
  ppq: number;
  tracks: TrackSummary[];
  tempos: { tick: number; bar: number; bpm: number }[];
  meters: { tick: number; bar: number; meter: string }[];
  lengthTicks: number;
  bars: number;
  seconds: number;
  /** Length as m:ss. */
  duration: string;
  notes: number;
  /** The first tempo, or 120 when the file has none. */
  tempo: number;
  /** Detected key, e.g. "E minor"; missing when the file has too few pitched notes. */
  key?: string;
  warnings: string[];
}

/** A problem found in a file, with the step that fixes it. */
export interface Problem {
  id: string;
  title: string;
  detail: string;
  count: number;
  fix?: Step;
}
