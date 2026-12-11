/**
 * Linking between the cards and the piano roll (proposal §10): one shared highlight that a card sets on hover or
 * focus and the roll reads. Pitch classes lit from Which notes? stay a separate set (CardEnv.highlight): they are a
 * toggle, this is a pointer.
 */
import type { Grid } from '../engine';

export type Link =
  /** A bar (1-based): a chord in Chord now or Chord progression. */
  | { kind: 'bar'; bar: number }
  /** The hits of one drum note on one step of the bar: a step in How does it groove?. */
  | { kind: 'step'; voice: string; note: number; step: number; steps: number };

export const sameLink = (a: Link | null, b: Link | null) => JSON.stringify(a) === JSON.stringify(b);

/** Beats (from the grid origin) a bar spans, as the roll counts them. */
export function barBeats(bar: number, grid: Pick<Grid, 'beatsPerBar'>): [number, number] {
  const bpb = grid.beatsPerBar;
  return [(bar - 1) * bpb, bar * bpb];
}

/** Step of the bar (0-based) a time falls on, rounded to the nearest step. */
export function stepOf(t: number, grid: Grid, steps: number): number {
  const beat = (t - grid.originMs) / grid.beatMs;
  const inBar = ((beat % grid.beatsPerBar) + grid.beatsPerBar) % grid.beatsPerBar;
  return Math.round((inBar * steps) / grid.beatsPerBar) % steps;
}

/** True when a roll note is one of the hits a step link points at. */
export function linkedNote(link: Link | null, n: { voice: string; pitch: number; start: number }, grid: Grid | null): boolean {
  if (!link || link.kind !== 'step' || !grid) return false;
  return n.voice === link.voice && n.pitch === link.note && stepOf(n.start, grid, link.steps) === link.step;
}
