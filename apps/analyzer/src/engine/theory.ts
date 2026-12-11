/** Names in the fixture convention: ASCII tonic and chord spellings, Roman numerals relative to the key's own scale. */
import { spell, TEMPLATES, type KeySig, type Spelling } from '@miditools/core';
import { MODE_STEPS } from './mode';
import type { KeyGuess, ModeName } from './types';

/** Major-key fifths for a tonic pitch class (F# over Gb, Db over C#), as core spells keys. */
const MAJOR_FIFTHS_BY_PC = [0, -5, 2, -3, 4, -1, 6, 1, -4, 3, -2, 5];
const MINOR_FIFTHS_BY_PC = [-3, 4, -1, -6, 1, -4, 3, -2, 5, 0, -5, 2];
/** Semitones from the parent major tonic up to the mode's tonic. */
const MODE_OFFSET: Partial<Record<ModeName, number>> = { major: 0, dorian: 2, phrygian: 4, lydian: 5, mixolydian: 7, minor: 9, aeolian: 9, locrian: 11 };

export interface Key {
  tonicPc: number;
  mode: ModeName;
}

/** The key signature whose letters spell this key's notes. */
export function keySig(k: Key | null): KeySig {
  if (!k) return { fifths: 0, mode: 'major' };
  if (k.mode === 'harmonic_minor') return { fifths: MINOR_FIFTHS_BY_PC[k.tonicPc], mode: 'minor' };
  if (k.mode === 'minor' || k.mode === 'aeolian') return { fifths: MINOR_FIFTHS_BY_PC[k.tonicPc], mode: 'minor' };
  const parent = (k.tonicPc - (MODE_OFFSET[k.mode] ?? 0) + 12) % 12;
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
    name: `${pretty(tonic)} ${k.mode.replace('_', ' ')}`,
    confidence,
    scale: MODE_STEPS[k.mode].map((s) => (k.tonicPc + s) % 12),
  };
}

const SUFFIX: Record<string, string> = { maj: '', min: 'm', dim: 'dim', aug: 'aug', sus2: 'sus2', sus4: 'sus4', '6': '6', m6: 'm6', '7': '7', maj7: 'maj7', m7: 'm7', m7b5: 'm7b5', dim7: 'dim7', add9: 'add9', '9': '9' };

/** ASCII chord symbol, shortest spelling: `Am7`, `Cmaj7`, `C/E`, `Bdim`, `Bm7b5`. */
export function chordSymbol(rootPc: number, kind: string, bassPc: number | null, key: Key | null): string {
  const ks = keySig(key);
  const base = ascii(spell(48 + rootPc, ks)) + (SUFFIX[kind] ?? kind);
  return bassPc === null || bassPc === rootPc ? base : `${base}/${ascii(spell(36 + bassPc, ks))}`;
}

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'];
const LOWER = new Set(['min', 'm6', 'm7', 'm7b5', 'dim', 'dim7']);
const QUALITY: Record<string, string> = { maj: '', min: '', dim: 'o', aug: '+', sus2: 'sus2', sus4: 'sus4', '6': '6', m6: '6', '7': '7', maj7: 'maj7', m7: '7', m7b5: '7b5', dim7: 'o7', add9: 'add9', '9': '9' };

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
      acc = 'b';
    } else {
      deg = steps.indexOf((rel + 11) % 12);
      acc = '#';
    }
  }
  const roman = LOWER.has(kind) ? ROMAN[deg].toLowerCase() : ROMAN[deg];
  let quality = QUALITY[kind] ?? '';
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
