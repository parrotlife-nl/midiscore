/** Notation model (proposal §7, §7.1): shaped after MusicXML/MEI. Single source of truth after transcription. */
import type { Fraction } from './fraction';
import type { Meter } from './raw';

export const SCHEMA_VERSION = 1;

export type ClefName = 'treble' | 'treble8va' | 'treble8vb' | 'bass' | 'bass8vb' | 'perc';
export type ChordStyle = 'standard' | 'jazz';
export type Mode = 'major' | 'minor';

export interface KeySig {
  fifths: number;
  mode: Mode;
}

export interface ScoreModel {
  schemaVersion: number;
  meta: { title: string; composer?: string; pageSize: 'A4' | 'Letter'; chordStyle: ChordStyle; swing?: number };
  measures: MeasureInfo[];
  parts: Part[];
  harmony: Harmony[];
}

export interface MeasureInfo {
  meter: Meter;
  /** Set on bar 1 and where the key changes. */
  key?: KeySig;
  /** BPM (quarter notes); set on bar 1 and where the tempo changes. */
  tempo?: number;
  barline?: 'end' | 'double';
  repeat?: 'start' | 'end';
  ending?: string;
  /** Grid used for this bar ('auto' result or forced), for display and re-transcription. */
  grid?: string;
  /** A manual edit touched this bar; re-transcribing a range protects it. */
  edited?: boolean;
}

export interface Harmony {
  measure: number;
  at: Fraction;
  symbol: ChordSymbol;
  extras?: Extra[];
}

export interface ChordSymbol {
  root: Spelling;
  /** template key, see transcribe/chords.ts */
  kind: string;
  bass?: Spelling;
}

export interface DrumMapEntry {
  notes: number[];
  name: string;
  /** steps above the bottom line (0 = bottom line) */
  position: number;
  head: 'normal' | 'x';
  open?: boolean;
}

export interface Part {
  id: string;
  name: string;
  abbr: string;
  channel?: number;
  drum: boolean;
  drumMap?: DrumMapEntry[];
  /** Octave transposition of the written part, in semitones (from octave clefs). */
  transpose?: number;
  staves: Staff[];
  extras?: Extra[];
}

export interface Staff {
  id: string;
  clefs: { measure: number; at: Fraction; clef: ClefName }[];
  measures: StaffMeasure[];
}

export interface StaffMeasure {
  voices: Voice[];
  extras?: Extra[];
  /** Control events attached to this bar of this staff. */
  dynamics?: { at: Fraction; mark: string }[];
  hairpins?: { at: Fraction; form: 'cres' | 'dim'; endMeasure: number; endAt: Fraction }[];
}

export interface Voice {
  events: Event[];
}

export interface Duration {
  /** 1 = whole, 2 = half, 4 = quarter, 8, 16, 32 */
  base: number;
  dots: number;
  tuplet?: { actual: number; normal: number; group: string };
}

export type Mark = 'accent' | 'staccato' | 'tenuto' | 'open';

interface EventBase {
  id: string;
  at: Fraction;
  dur: Duration;
  grace?: boolean;
  marks: Mark[];
  /** Slur ids this event starts ("s:<id>") or ends ("e:<id>"). */
  slurs?: string[];
  dynamic?: string;
  /** Beam group id within the bar; events sharing it are beamed. */
  beam?: string;
  source?: { tOn: number; tOff: number };
  extras?: Extra[];
}

export interface Note {
  pitch: number;
  spelling: Spelling;
  vel: number;
  head?: 'normal' | 'x';
  ghost?: boolean;
  tieToNext?: boolean;
  /** User respelled this note; automatic respelling keeps it. */
  spellingLocked?: boolean;
  /** Written accidental to display, computed by layout (spelling.ts). */
  accid?: 's' | 'f' | 'n' | 'ss' | 'ff';
  cautionary?: boolean;
  id: string;
}

export interface Spelling {
  /** 'C'..'B' */
  step: string;
  alter: number;
  octave: number;
}

export interface NoteEvent extends EventBase {
  kind: 'note';
  notes: Note[]; // 1 = single note, >1 = chord
}

export interface RestEvent extends EventBase {
  kind: 'rest';
  measureRest?: boolean;
}

export type Event = NoteEvent | RestEvent;

export interface Extra {
  format: 'musicxml';
  element: string;
  xml: string;
}

let idCounter = 0;
export function newId(prefix = 'e'): string {
  idCounter = (idCounter + 1) % 1e9;
  return `${prefix}${Date.now().toString(36).slice(-4)}${idCounter.toString(36)}`;
}

/** Ticks per bar for a meter. */
export const barTicks = (m: Meter) => (m.count * 1920) / m.unit;

export const isCompound = (m: Meter) => m.unit >= 8 && m.count % 3 === 0;

/** Length of one beat in ticks (dotted quarter in compound meters). */
export function beatTicks(m: Meter): number {
  if (isCompound(m)) return (3 * 1920) / m.unit;
  return 1920 / m.unit;
}
