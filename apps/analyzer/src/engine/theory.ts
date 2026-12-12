/** Names in the fixture convention: ASCII tonic and chord spellings, Roman numerals relative to the key's own scale. */
import { spell, TEMPLATES, vocabulary, type KeySig, type Spelling } from '@miditools/core';
import type { KeyGuess, ModeName } from './types';

const MODE_IDS: ModeName[] = ['major', 'minor', 'aeolian', 'dorian', 'phrygian', 'lydian', 'mixolydian', 'locrian', 'harmonic_minor'];

/** Scale steps per mode, from the shared vocabulary (Core spec §4.5, §5.4), for numerals and key signatures. */
export const MODE_STEPS = Object.fromEntries(
  MODE_IDS.map((id) => {
    const mode = vocabulary().modes[id];
    if (!mode) throw new Error(`The vocabulary has no mode "${id}"`);
    return [id, mode.intervals];
  }),
) as Record<ModeName, number[]>;

/** Major-key fifths for a tonic pitch class (F# over Gb, Db over C#), as core spells keys. */
const MAJOR_FIFTHS_BY_PC = [0, -5, 2, -3, 4, -1, 6, 1, -4, 3, -2, 5];
const MINOR_FIFTHS_BY_PC = [-3, 4, -1, -6, 1, -4, 3, -2, 5, 0, -5, 2];
/**
 * Semitones from the parent major tonic up to the mode's tonic: the rotation of the major scale that gives the mode.
 * Computed once; harmonic minor is no rotation of major and keySig handles it before looking here.
 */
const MODE_OFFSET = Object.fromEntries(
  (Object.keys(MODE_STEPS) as ModeName[])
    .filter((m) => m !== 'harmonic_minor')
    .map((mode) => {
      const major = MODE_STEPS.major;
      const want = MODE_STEPS[mode].join();
      const r = major.find((r) => major.map((s) => (s - r + 12) % 12).sort((a, b) => a - b).join() === want);
      if (r === undefined) throw new Error(`Mode "${mode}" is not a rotation of the major scale`);
      return [mode, r];
    }),
) as Partial<Record<ModeName, number>>;

export interface Key {
  tonicPc: number;
  mode: ModeName;
}

/** The key signature whose letters spell this key's notes. */
export function keySig(k: Key | null): KeySig {
  if (!k) return { fifths: 0, mode: 'major' };
  if (k.mode === 'harmonic_minor') return { fifths: MINOR_FIFTHS_BY_PC[k.tonicPc], mode: 'minor' };
  if (k.mode === 'minor' || k.mode === 'aeolian') return { fifths: MINOR_FIFTHS_BY_PC[k.tonicPc], mode: 'minor' };
  const parent = (k.tonicPc - MODE_OFFSET[k.mode]! + 12) % 12;
  return { fifths: MAJOR_FIFTHS_BY_PC[parent], mode: 'major' };
}

export const ascii = (s: Spelling) => s.step + (s.alter > 0 ? '#'.repeat(s.alter) : 'b'.repeat(-s.alter));
const pretty = (s: string) => s.replace('#', '♯').replace(/^([A-G])b/, '$1♭');

export function keyGuess(k: Key, confidence: number, majorMinor: 'major' | 'minor'): KeyGuess {
  const tonic = ascii(spell(60 + k.tonicPc, keySig(k)));
  return {
    tonic,
    tonicPc: k.tonicPc,
    mode: k.mode,
    majorMinor,
    name: `${pretty(tonic)} ${vocabulary().modes[k.mode].name}`,
    confidence,
    scale: MODE_STEPS[k.mode].map((s) => (k.tonicPc + s) % 12),
  };
}


/** ASCII chord symbol, shortest spelling: `Am7`, `Cmaj7`, `C/E`, `Bdim`, `Bm7b5`. */
export function chordSymbol(rootPc: number, kind: string, bassPc: number | null, key: Key | null): string {
  const ks = keySig(key);
  const base = ascii(spell(48 + rootPc, ks)) + (vocabulary().chords[kind]?.ascii ?? kind);
  return bassPc === null || bassPc === rootPc ? base : `${base}/${ascii(spell(36 + bassPc, ks))}`;
}

const ROMAN = vocabulary().numerals.degrees;

/**
 * Roman numeral against the major scale for modes with a major third and the natural minor scale for the others,
 * as the fixtures write them: F is VI in A minor, bII in E phrygian, bVII in G mixolydian; G7 is IV7 in D dorian.
 * Inversions as figures: 6, 64; 65, 43, 42.
 */
export function numeral(rootPc: number, kind: string, bassPc: number | null, key: Key): string {
  const own = MODE_STEPS[key.mode];
  const minorBased = !own.includes(4);
  const steps = MODE_STEPS[minorBased ? 'minor' : 'major'];
  const rel = (rootPc - key.tonicPc + 12) % 12;
  let deg = steps.indexOf(rel);
  let acc = '';
  // Minor-based keys name their own raised 6th and 7th plainly (viio in harmonic minor, vio in dorian), as in
  // common practice; lowered degrees keep their flat (bII in phrygian).
  const d = own.indexOf(rel);
  if (deg < 0 && minorBased && d >= 0 && own[d] > steps[d]) deg = d;
  if (deg < 0) {
    const up = steps.indexOf((rel + 1) % 12);
    // Never a flattened tonic: a root a semitone below it is a raised 7th.
    if (up > 0) {
      deg = up;
      acc = vocabulary().numerals.accidentals.flat;
    } else {
      deg = steps.indexOf((rel + 11) % 12);
      acc = vocabulary().numerals.accidentals.sharp;
    }
  }
  const written = vocabulary().chords[kind]?.numeral;
  // A kind the vocabulary doesn't know would be written wrongly without notice.
  if (!written) throw new Error(`The vocabulary has no numeral for chord kind "${kind}"`);
  const roman = written.case === 'lower' ? ROMAN[deg].toLowerCase() : ROMAN[deg];
  let quality = written.suffix;
  const tpl = TEMPLATES.find((t) => t.kind === kind);
  if (tpl && bassPc !== null && bassPc !== rootPc) {
    const iv = (bassPc - rootPc + 12) % 12;
    const seventh = tpl.pcs.length === 4 && (tpl.pcs.includes(10) || tpl.pcs.includes(11) || kind === 'dim7');
    const third = iv === 3 || iv === 4;
    const fifth = iv === 6 || iv === 7 || iv === 8;
    if (seventh) {
      const fig = third ? '65' : fifth ? '43' : '42';
      quality = kind === 'dim7' ? `o${fig}` : kind === 'm7b5' ? `${fig}b5` : fig;
    } else if (tpl.pcs.length === 3) {
      quality = (kind === 'dim' ? 'o' : kind === 'aug' ? '+' : '') + (third ? '6' : fifth ? '64' : '');
    }
  }
  return acc + roman + quality;
}
