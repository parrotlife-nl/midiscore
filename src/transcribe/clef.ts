/** Automatic clef (proposal §6.9). */
import type { ClefName } from '../model/score';

const NATURAL = [0, 0, 1, 1, 2, 3, 3, 4, 4, 5, 5, 6];
/** Diatonic index (C0 = 0) of a pitch, white-key approximation. */
const dia = (p: number) => (Math.floor(p / 12) - 1) * 7 + NATURAL[((p % 12) + 12) % 12];

/** [bottom line, top line] diatonic index of the written staff, and the octave shift written-vs-sounding (in diatonic steps). */
export const CLEF_RANGE: Record<Exclude<ClefName, 'perc'>, { bottom: number; top: number; shift: number }> = {
  treble: { bottom: 30, top: 38, shift: 0 },
  treble8va: { bottom: 30, top: 38, shift: -7 },
  treble8vb: { bottom: 30, top: 38, shift: 7 },
  bass: { bottom: 18, top: 26, shift: 0 },
  bass8vb: { bottom: 18, top: 26, shift: 7 },
};

/** Octave displacement of written pitch relative to sounding pitch for a clef (+1 = written an octave higher). */
export const clefOctaveShift = (c: ClefName): number => (c === 'bass8vb' || c === 'treble8vb' ? 1 : c === 'treble8va' ? -1 : 0);

export function ledgerLines(pitches: number[], clef: Exclude<ClefName, 'perc'>): number {
  const r = CLEF_RANGE[clef];
  let total = 0;
  for (const p of pitches) {
    const d = dia(p) + r.shift;
    if (d > r.top) total += Math.floor((d - r.top) / 2);
    else if (d < r.bottom) total += Math.floor((r.bottom - d) / 2);
  }
  return total;
}

export function chooseClef(pitches: number[]): ClefName {
  if (!pitches.length) return 'treble';
  const s = [...pitches].sort((a, b) => a - b);
  const median = s[Math.floor(s.length / 2)];
  let clef: Exclude<ClefName, 'perc'> = median < 40 ? 'bass8vb' : median < 55 ? 'bass' : median < 84 ? 'treble' : 'treble8va';
  const cur = ledgerLines(pitches, clef);
  let best = clef;
  let bestCount = cur;
  for (const c of ['bass8vb', 'bass', 'treble', 'treble8va'] as const) {
    const n = ledgerLines(pitches, c);
    if (n < bestCount) {
      best = c;
      bestCount = n;
    }
  }
  // Only switch when the other clef needs clearly fewer ledger lines.
  if (best !== clef && bestCount < cur * 0.6 && cur - bestCount >= 2) clef = best;
  return clef;
}

/** A part spanning more than ~2.5 octaves with many notes at both ends: propose a grand staff (phase 3). */
export function suggestGrandStaff(pitches: number[]): boolean {
  if (pitches.length < 16) return false;
  const s = [...pitches].sort((a, b) => a - b);
  const lo = s[Math.floor(s.length * 0.1)];
  const hi = s[Math.floor(s.length * 0.9)];
  return hi - lo > 30;
}
