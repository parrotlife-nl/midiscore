/** Music vocabulary shared by every tool: keys, spelled pitches, chord symbols and meter arithmetic. */
import type { Meter } from './raw';

export type Mode = 'major' | 'minor';
export type ChordStyle = 'standard' | 'jazz';

export interface KeySig {
  fifths: number;
  mode: Mode;
}

export interface Spelling {
  /** 'C'..'B' */
  step: string;
  alter: number;
  octave: number;
}

export interface ChordSymbol {
  root: Spelling;
  /** template key, see theory/chords.ts */
  kind: string;
  bass?: Spelling;
}

/** Ticks per bar for a meter. */
export const barTicks = (m: Meter) => (m.count * 1920) / m.unit;

export const isCompound = (m: Meter) => m.unit >= 8 && m.count % 3 === 0;

/** Length of one beat in ticks (dotted quarter in compound meters). */
export function beatTicks(m: Meter): number {
  if (isCompound(m)) return (3 * 1920) / m.unit;
  return 1920 / m.unit;
}
