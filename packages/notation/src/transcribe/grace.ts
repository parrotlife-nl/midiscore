/**
 * Grace notes (proposal §6.10): a very short note that ends at or just before the next note on its channel, off the
 * grid, is an ornament of that next note rather than a rhythmic event of its own.
 */
import { GRID_TICKS, beatAt, quantizeOnsets, spell, ticksToFrac, type Bar, type BeatGrid, type GridName, type KeySig, type RawNote } from '@miditools/core';
import { newId, type Event, type Note } from '../model/score';

/** Shorter than this (ticks at 480 per quarter: a 32nd) and a note may be a grace note. */
export const GRACE_MAX_HELD = 60;
/** The grace note's end may lie this far before the main note's onset… */
export const GRACE_MAX_GAP = 60;
/** …or overlap it by this much (legato playing). */
export const GRACE_MAX_OVERLAP = 30;
/** Notes starting within this many ticks of each other are one grace event (a grace chord). */
const SAME_ONSET = 10;

export interface GraceGroup {
  /** Index of the main note. */
  main: number;
  /** Grace events in playing order; each is the indices of its simultaneous notes. */
  graces: number[][];
}

/**
 * Find grace notes among one channel's notes. `on`/`off` are (unswung) ticks and `beats` the grid that quantising all
 * of them chose. A note is off the grid when it lies more than a quarter of its beat's grid step from a grid point, or
 * when its nearest grid point is the next note's (it would merge into a chord with it). A real fast run sits on its
 * grid and stays as it is.
 */
export function findGraces(on: number[], off: number[], beats: BeatGrid[]): GraceGroup[] {
  const order = on.map((_t, i) => i).sort((a, b) => on[a] - on[b]);
  const clusters: number[][] = [];
  for (const i of order) {
    const last = clusters[clusters.length - 1];
    if (last && on[i] - on[last[0]] <= SAME_ONSET) last.push(i);
    else clusters.push([i]);
  }
  const step = (i: number) => GRID_TICKS[beatAt(beats, on[i]).grid];
  const point = (i: number) => {
    const b = beatAt(beats, on[i]);
    return b.start + Math.round((on[i] - b.start) / step(i)) * step(i);
  };
  const isGrace = (c: number) => {
    const next = clusters[c + 1];
    if (!next) return false;
    const nextOn = on[next[0]];
    const ends = clusters[c].every((i) => off[i] - on[i] < GRACE_MAX_HELD && off[i] >= nextOn - GRACE_MAX_GAP && off[i] <= nextOn + GRACE_MAX_OVERLAP);
    const i = clusters[c][0];
    return ends && (Math.abs(on[i] - point(i)) > step(i) / 4 || point(i) === point(next[0]));
  };
  const groups: GraceGroup[] = [];
  let c = 0;
  while (c < clusters.length) {
    let e = c;
    while (isGrace(e)) e++;
    // clusters c..e-1 are grace events of the first note of cluster e
    if (e > c) groups.push({ main: clusters[e][0], graces: clusters.slice(c, e) });
    c = e + 1;
  }
  return groups;
}

/** Grace groups of one channel's notes, as the notes themselves; `uns` removes swing, `gridFor` is the bar's grid. */
export function graceNotes(
  notes: RawNote[],
  uns: (t: number) => number,
  bars: Bar[],
  gridFor: (barIndex: number) => GridName,
): { main: RawNote; graces: RawNote[][] }[] {
  const on = notes.map((n) => Math.max(0, uns(n.on)));
  const off = notes.map((n, i) => Math.max(on[i] + 1, uns(n.off)));
  const { beats } = quantizeOnsets(on, bars, gridFor);
  return findGraces(on, off, beats).map((g) => ({ main: notes[g.main], graces: g.graces.map((c) => c.map((i) => notes[i])) }));
}

/**
 * The grace events written before a main note at `at` (ticks in the bar). A single grace note is a slashed 8th, a
 * group are 16ths. Spelling follows the step to the main note, as a passing note's would.
 */
export function graceEvents(graces: { pitch: number; vel: number; raw: RawNote }[][], main: Note[], at: number, key: KeySig): Event[] {
  const base = graces.length === 1 ? 8 : 16;
  return graces.map((g, gi) => {
    const next = gi + 1 < graces.length ? graces[gi + 1].map((n) => n.pitch) : main.map((n) => n.pitch);
    const notes: Note[] = g.map((n) => {
      const near = next.reduce((b, p) => (Math.abs(p - n.pitch) < Math.abs(b - n.pitch) ? p : b), next[0]);
      const dir = near !== n.pitch && Math.abs(near - n.pitch) <= 2 ? Math.sign(near - n.pitch) : 0;
      return { id: newId('m'), pitch: n.pitch, vel: n.vel, spelling: spell(n.pitch, key, dir) };
    });
    return { id: newId('n'), kind: 'note', at: ticksToFrac(at), dur: { base, dots: 0 }, grace: true, marks: [], notes, source: { tOn: g[0].raw.tOn, tOff: g[0].raw.tOff } };
  });
}
