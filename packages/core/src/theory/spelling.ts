/** Key detection (Krumhansl–Schmuckler) and pitch spelling (proposal §6.8); modes come from the vocabulary (§5.4). */
import type { KeySig, Spelling } from '../model/music';
import { vocabulary, vocabularyMode, type ModeId } from '../profiles/vocabulary';

const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

export const STEPS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
const NATURAL_PC = [0, 2, 4, 5, 7, 9, 11];
/** Major-key fifths for a tonic pitch class (F# preferred over Gb, Db over C#). */
const MAJOR_FIFTHS_BY_PC = [0, -5, 2, -3, 4, -1, 6, 1, -4, 3, -2, 5];
/** Minor-key fifths for a tonic pitch class (Eb minor over D# minor, C# minor, F# minor). */
const MINOR_FIFTHS_BY_PC = [-3, 4, -1, -6, 1, -4, 3, -2, 5, 0, -5, 2];

function correlate(a: number[], b: number[]): number {
  const n = a.length;
  const ma = a.reduce((s, x) => s + x, 0) / n;
  const mb = b.reduce((s, x) => s + x, 0) / n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return da && db ? num / Math.sqrt(da * db) : 0;
}

export interface KeyCandidate extends KeySig {
  score: number;
}

/** Best and runner-up key for a duration-weighted pitch-class histogram. */
export function detectKey(hist: number[]): KeyCandidate[] {
  const out: KeyCandidate[] = [];
  if (hist.every((x) => x === 0)) return [{ fifths: 0, mode: 'major', score: 0 }, { fifths: 0, mode: 'minor', score: 0 }];
  for (let tonic = 0; tonic < 12; tonic++) {
    const rot = (p: number[]) => p.map((_, i) => p[(i - tonic + 12) % 12]);
    out.push({ fifths: MAJOR_FIFTHS_BY_PC[tonic], mode: 'major', score: correlate(hist, rot(MAJOR)) });
    out.push({ fifths: MINOR_FIFTHS_BY_PC[tonic], mode: 'minor', score: correlate(hist, rot(MINOR)) });
  }
  out.sort((a, b) => b.score - a.score);
  return out.slice(0, 2);
}

function modeIntervals(mode: ModeId): number[] {
  const m = vocabularyMode(mode);
  if (!m) throw new Error(`Unknown mode ${mode}`);
  return m.intervals;
}

const signatureDegrees = new Map<ModeId, number>();
/**
 * The degree of the major scale a mode's tonic sits on, so the key signature's major tonic finds the mode's tonic:
 * the rotation of the major scale sharing the most notes with the mode (minor: the 6th degree; harmonic minor too).
 */
function signatureDegree(mode: ModeId): number {
  const known = signatureDegrees.get(mode);
  if (known !== undefined) return known;
  const major = vocabulary().modes.major.intervals;
  const own = new Set(modeIntervals(mode));
  let best = 0;
  let bestShared = -1;
  major.forEach((start, i) => {
    const shared = major.filter((x) => own.has((x - start + 12) % 12)).length;
    if (shared > bestShared) [best, bestShared] = [i, shared];
  });
  signatureDegrees.set(mode, best);
  return best;
}

/** Tonic letter (0 = C) and pitch class of a key: the signature's major tonic moved to the mode's degree. */
function tonicOf(k: KeySig): { letter: number; pc: number } {
  const majorLetter = (((k.fifths * 4) % 7) + 7) % 7;
  const majorPc = (((k.fifths * 7) % 12) + 12) % 12;
  const r = signatureDegree(k.mode);
  return { letter: (majorLetter + r) % 7, pc: (majorPc + vocabulary().modes.major.intervals[r]) % 12 };
}

/** Pitch name with ♯ and ♭ (F♯, B♭). */
export const spellingText = (s: Spelling) => s.step + (s.alter > 0 ? '♯'.repeat(s.alter) : '♭'.repeat(-s.alter));

/** "A minor", "D Dorian": tonic and the vocabulary's mode name. */
export function keyName(k: KeySig): string {
  const t = tonicOf(k);
  return `${spellingText(spellWithLetter(60 + t.pc, t.letter))} ${vocabularyMode(k.mode)!.name}`;
}

/**
 * Letter (scale degree 0–6) of a semitone above the tonic that lies outside the mode: its degree in the major or
 * minor scale (♭3 and ♮3 on the third, likewise the sixth and seventh), ♭2 and ♯4 for the two in neither.
 */
const CHROMATIC_DEGREE = [0, 1, 1, 2, 2, 3, 3, 4, 5, 5, 6, 6];

function degreeOf(rel: number, key: KeySig, dir: number): number {
  const scale = modeIntervals(key.mode);
  // Scale degrees are letters only in seven-note modes.
  const heptatonic = scale.length === 7;
  if (heptatonic && scale.includes(rel)) return scale.indexOf(rel);
  if (dir > 0 && heptatonic) {
    // Going up: the scale note below, raised.
    let below = rel;
    while (!scale.includes(below)) below = (below + 11) % 12;
    return scale.indexOf(below);
  }
  if (dir < 0 && rel === 6) return 4;
  // Sharp-side keys with a major third name the semitone above the tonic as a raised tonic (C♯ in D, D♭ in F).
  if (dir === 0 && rel === 1 && scale.includes(4) && key.fifths >= 0) return 0;
  return CHROMATIC_DEGREE[rel];
}

/**
 * Spell a MIDI pitch in a key: scale notes use the key's letters; chromatic notes follow the key and the
 * direction of the line (dir > 0 up, < 0 down, 0 unknown).
 */
export function spell(pitch: number, key: KeySig, dir = 0): Spelling {
  const t = tonicOf(key);
  const rel = (((pitch - t.pc) % 12) + 12) % 12;
  return spellWithLetter(pitch, (t.letter + degreeOf(rel, key, dir)) % 7);
}

export function spellWithLetter(pitch: number, letter: number): Spelling {
  const pc = ((pitch % 12) + 12) % 12;
  let alter = pc - NATURAL_PC[letter];
  if (alter > 6) alter -= 12;
  if (alter < -6) alter += 12;
  const octave = Math.round((pitch - alter - NATURAL_PC[letter]) / 12) - 1;
  return { step: STEPS[letter], alter, octave };
}

/** Enharmonic alternative (F♯ ↔ G♭); prefers single accidentals. */
export function respell(pitch: number, s: Spelling): Spelling {
  const letter = STEPS.indexOf(s.step);
  const opts = [-1, 1, -2, 2].map((d) => spellWithLetter(pitch, (letter + d + 7) % 7)).filter((o) => Math.abs(o.alter) <= 1);
  opts.sort((a, b) => Math.abs(a.alter) - Math.abs(b.alter));
  return opts[0] ?? s;
}

export const spellingPitch = (s: Spelling) => (s.octave + 1) * 12 + NATURAL_PC[STEPS.indexOf(s.step)] + s.alter;

/** Alteration of each letter (C..B) in a key signature. */
export function keyAlters(fifths: number): number[] {
  const alters = [0, 0, 0, 0, 0, 0, 0];
  const sharpOrder = [3, 0, 4, 1, 5, 2, 6]; // F C G D A E B
  const flatOrder = [6, 2, 5, 1, 4, 0, 3]; // B E A D G C F
  if (fifths > 0) for (let i = 0; i < fifths; i++) alters[sharpOrder[i]] = 1;
  if (fifths < 0) for (let i = 0; i < -fifths; i++) alters[flatOrder[i]] = -1;
  return alters;
}
