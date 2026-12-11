/** Music vocabulary shared by every tool: keys, spelled pitches, chord symbols and meter arithmetic. */
import type { ModeId } from '../profiles/vocabulary';
import type { Meter } from './raw';

export type ChordStyle = 'standard' | 'jazz';

export interface KeySig {
  fifths: number;
  /** A vocabulary mode id (Core spec §5.4). */
  mode: ModeId;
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

/** Beats per bar and beat length in ticks, as the metronome counts: 6/8, 9/8 and 12/8 count dotted quarters, 3/8 eighths. */
export function beatsOf(m: { count: number; unit: number }): { beats: number; len: number } {
  if (m.unit === 8 && m.count % 3 === 0 && m.count > 3) return { beats: m.count / 3, len: 720 };
  return { beats: m.count, len: 1920 / m.unit };
}

/** Length of one beat in ticks (dotted quarter in compound meters). */
export function beatTicks(m: Meter): number {
  if (isCompound(m)) return (3 * 1920) / m.unit;
  return 1920 / m.unit;
}
