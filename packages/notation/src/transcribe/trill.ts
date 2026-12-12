/**
 * Trills (proposal §6.10): a fast alternation between two neighbouring pitches becomes one note on the first pitch,
 * over the whole length, marked 'trill'. Runs on one non-drum channel's raw notes, before quantization and before
 * the hand and voice splits, so the trill is one long note from the start.
 */
import { PPQ, type RawNote } from '@miditools/core';

const SIXTEENTH = PPQ / 4;
/**
 * "At least 4 alternations": 4 pairs of first and second pitch (a b a b a b a b), so 8 notes. Fewer stay notes.
 */
export const TRILL_MIN_NOTES = 8;
/**
 * Fast means each note is shorter than a 16th: played length below a 16th, and onset to next onset below 85 % of a
 * 16th. The margin keeps rushed 16ths (a measured figure, not an ornament) from turning into a trill.
 */
const MAX_IOI = SIXTEENTH * 0.85;
const MAX_LEN = SIXTEENTH;

/**
 * Notes of one channel → the same notes with each trill run replaced by one note, and the set of those notes.
 * A run: notes in onset order that strictly alternate between two pitches 1 or 2 semitones apart, every note fast
 * (see MAX_IOI, MAX_LEN), and no other note starting inside it at a pitch between the two (that would be a melody,
 * not a trill). Notes at other pitches may sound meanwhile (an accompaniment) and are kept.
 */
export function detectTrills(notes: RawNote[]): { notes: RawNote[]; trills: Set<RawNote> } {
  const sorted = [...notes].sort((a, b) => a.on - b.on || a.pitch - b.pitch);
  const used = new Set<RawNote>();
  const trills = new Set<RawNote>();
  const out: RawNote[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const first = sorted[i];
    if (used.has(first)) continue;
    const run = runFrom(sorted, i);
    if (run.length < TRILL_MIN_NOTES) continue;
    for (const n of run) used.add(n);
    const merged: RawNote = { ...first, off: Math.max(...run.map((n) => n.off)), tOff: Math.max(...run.map((n) => n.tOff)) };
    trills.add(merged);
    out.push(merged);
  }
  if (!trills.size) return { notes, trills };
  for (const n of sorted) if (!used.has(n)) out.push(n);
  out.sort((a, b) => a.on - b.on || a.pitch - b.pitch);
  return { notes: out, trills };
}

/** The longest alternating run starting at sorted[i] (only its start is fixed). */
function runFrom(sorted: RawNote[], i: number): RawNote[] {
  const a = sorted[i];
  if (a.off - a.on >= MAX_LEN) return [a];
  const run = [a];
  let other = -1;
  let prev = a;
  for (let j = i + 1; j < sorted.length; j++) {
    const n = sorted[j];
    if (n.on - prev.on >= MAX_IOI) break;
    const d = n.pitch - a.pitch;
    if (other < 0) {
      // Before the second pitch is known only notes within a whole tone take part; others are accompaniment.
      if (Math.abs(d) > 2) continue;
      if (d === 0) break;
      other = n.pitch;
    } else {
      const lo = Math.min(a.pitch, other);
      const hi = Math.max(a.pitch, other);
      if (n.pitch < lo || n.pitch > hi) continue;
      if (n.pitch !== (run.length % 2 ? other : a.pitch)) break;
    }
    if (n.off - n.on >= MAX_LEN) break;
    run.push(n);
    prev = n;
  }
  return run;
}
