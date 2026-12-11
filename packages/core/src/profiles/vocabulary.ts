/**
 * The music vocabulary (Core spec §5.4): one data file in profiles/vocabulary/, bundled because every tool needs it
 * offline and it is small. Tools take names from here rather than keeping their own lists.
 */
import data from '../../../../profiles/vocabulary/vocabulary.json';
import { validateFile } from './schema';

/** A mode id of the bundled vocabulary (major, minor, harmonic_minor, dorian, …). */
export type ModeId = keyof typeof data.modes;

export interface VocabularyMode {
  name: string;
  intervals: number[];
  musicxml: 'major' | 'minor' | 'ionian' | 'dorian' | 'phrygian' | 'lydian' | 'mixolydian' | 'aeolian' | 'locrian';
  same_as?: string;
}

export interface ChordSuffix {
  intervals: number[];
  ascii: string;
  standard: string;
  jazz: string;
  /** How a Roman numeral writes this kind: case, and a suffix built from numerals.suffixes (m7b5 → vii7b5). */
  numeral: { case: 'upper' | 'lower'; suffix: string };
  /** Other suffixes accepted when a symbol is typed or read. */
  aliases?: string[];
}

export interface SwingPreset {
  id: string;
  name: string;
  pct: number;
}

export interface Vocabulary {
  app: 'miditools';
  kind: 'vocabulary';
  schemaVersion: 2;
  modes: Record<ModeId, VocabularyMode>;
  numerals: {
    degrees: string[];
    case: { upper: string; lower: string };
    accidentals: { flat: string; sharp: string };
    suffixes: Record<string, string>;
    secondary_separator: string;
    examples?: Record<string, string>;
  };
  chords: Record<string, ChordSuffix>;
  swing: { match_tolerance_pct: number; presets: SwingPreset[] };
  voices: {
    alt_suffix: string;
    drums: Record<string, { name: string; gm_note: number; fallback?: string[] }>;
    melodic: Record<string, { name: string }>;
  };
}

/** Validates a vocabulary file; the bundled one is checked by the tests and on first use. */
export const validateVocabulary = (value: unknown) => validateFile<Vocabulary>(value, 'vocabulary.schema.json', ['vocabulary'], 'Vocabulary');

let cached: Vocabulary | null = null;
export function vocabulary(): Vocabulary {
  return (cached ??= validateVocabulary(data));
}

export const vocabularyMode = (id: string): VocabularyMode | undefined => vocabulary().modes[id as ModeId];

/** The mode a MusicXML <mode> names: the first vocabulary mode that exports as it (minor, not harmonic_minor). */
export function modeFromMusicXml(value: string): ModeId | null {
  for (const [id, m] of Object.entries(vocabulary().modes)) if (m.musicxml === value) return id as ModeId;
  return null;
}

/** Pitch classes of a mode on a tonic pitch class (0 = C). */
export function modePitchClasses(id: string, tonicPc: number): number[] {
  const m = vocabularyMode(id);
  if (!m) throw new Error(`Unknown mode ${id}`);
  return m.intervals.map((i) => (((tonicPc + i) % 12) + 12) % 12);
}

/** The swing preset within the vocabulary's tolerance of `pct`, nearest first; null when none matches. */
export function swingPreset(pct: number): SwingPreset | null {
  const { presets, match_tolerance_pct: tol } = vocabulary().swing;
  let best: SwingPreset | null = null;
  for (const p of presets) if (Math.abs(p.pct - pct) <= tol && (!best || Math.abs(p.pct - pct) < Math.abs(best.pct - pct))) best = p;
  return best;
}

/** Voice id → its base drum id (kick_alt → kick), or itself. */
export function baseVoiceId(id: string): string {
  const suffix = vocabulary().voices.alt_suffix;
  return id.endsWith(suffix) ? id.slice(0, -suffix.length) : id;
}

/** Whether a voice id is in the vocabulary (an alt of a drum voice counts). */
export function isVocabularyVoice(id: string): boolean {
  const v = vocabulary().voices;
  return id in v.melodic || baseVoiceId(id) in v.drums;
}

/** General MIDI note of a drum voice id (an alt maps to its base voice); null for melodic or unknown ids. */
export const gmNoteOfVoice = (id: string): number | null => vocabulary().voices.drums[baseVoiceId(id)]?.gm_note ?? null;

/** Drum voice id of a General MIDI note, or null. */
export function voiceOfGmNote(note: number): string | null {
  for (const [id, v] of Object.entries(vocabulary().voices.drums)) if (v.gm_note === note) return id;
  return null;
}

export interface ParsedNumeral {
  accidental: -1 | 0 | 1;
  /** Scale degree 1–7. */
  degree: number;
  /** Upper case: major or augmented; lower case: minor or diminished. */
  upper: boolean;
  suffixes: string[];
  /** The degree a secondary chord leans on (V/V → the second V), if any. */
  of?: ParsedNumeral;
}

/** Reads a Roman numeral in the vocabulary's convention (bVII, i7, viio7, vii7b5, V/V); null if it doesn't follow it. */
export function parseNumeral(text: string): ParsedNumeral | null {
  const n = vocabulary().numerals;
  const [main, of, extra] = text.split(n.secondary_separator);
  if (extra !== undefined) return null;
  const head = parseOne(main, n, true);
  if (!head) return null;
  if (of === undefined) return head;
  const target = parseOne(of, n, false);
  return target ? { ...head, of: target } : null;
}

function parseOne(text: string, n: Vocabulary['numerals'], withSuffixes: boolean): ParsedNumeral | null {
  let rest = text;
  let accidental: -1 | 0 | 1 = 0;
  if (rest.startsWith(n.accidentals.flat)) { accidental = -1; rest = rest.slice(n.accidentals.flat.length); }
  else if (rest.startsWith(n.accidentals.sharp)) { accidental = 1; rest = rest.slice(n.accidentals.sharp.length); }
  // Longest degree first, so VII is not read as V.
  const byLength = n.degrees.map((d, i) => ({ d, i })).sort((a, b) => b.d.length - a.d.length);
  const hit = byLength.find(({ d }) => rest.startsWith(d) || rest.startsWith(d.toLowerCase()));
  if (!hit) return null;
  const upper = rest.startsWith(hit.d);
  rest = rest.slice(hit.d.length);
  const suffixes: string[] = [];
  const known = Object.keys(n.suffixes).sort((a, b) => b.length - a.length);
  while (rest) {
    if (!withSuffixes) return null;
    const s = known.find((k) => rest.startsWith(k));
    if (!s) return null;
    suffixes.push(s);
    rest = rest.slice(s.length);
  }
  return { accidental, degree: hit.i + 1, upper, suffixes };
}

const ROOT = /^([A-G])([#b]?)(.*?)(?:\/([A-G][#b]?))?$/;

/** Reads an ASCII chord symbol (Am7, C/E, Bm7b5) into its root, vocabulary chord kind and bass; null if unknown. */
export function parseChordSymbol(symbol: string): { root: string; kind: string; bass?: string } | null {
  const m = ROOT.exec(symbol);
  if (!m) return null;
  const kind = Object.entries(vocabulary().chords).find(([, c]) => c.ascii === m[3])?.[0];
  if (kind === undefined) return null;
  return { root: m[1] + m[2], kind, ...(m[4] ? { bass: m[4] } : {}) };
}
