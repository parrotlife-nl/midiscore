/**
 * Meter from the notes (proposal §6): MIDI clock gives the tempo only, so the bar length and its beat unit come
 * from what is played. Onsets go on a 16th grid per stream (one per drum instrument, one per melodic voice),
 * weighted by velocity with kicks and low notes counting more. The bar length is the period at which the streams
 * repeat best (agreement of each stream with itself one bar later, so accents and kick/snare placement count);
 * within a 12-step bar the strong positions tell 3/4 from 6/8, and in an odd x/8 bar they give the grouping.
 * Positions in the bar are counted from the current meter's first downbeat; a new bar length takes the phase of
 * its strongest position, and starts at the first bar of the run of bars that repeat in it.
 */
import type { Meter } from './types';

export interface MeterOnset {
  /** Position in quarter notes from bar 1 beat 1. */
  pos: number;
  /** Salience: velocity, more for kicks and low notes. */
  w: number;
  /** Drum instrument or melodic voice. */
  stream: number;
  /** Velocity at or above the accent threshold. */
  accent: boolean;
  /** A kick drum (its accents alone do not make a march out of a rock beat). */
  kick: boolean;
}

interface Candidate {
  /** Bar length in 16ths. */
  steps: number;
  count: number;
  unit: number;
}

/** Order matters on ties: the first is the default. */
const CANDIDATES: Candidate[] = [
  { steps: 16, count: 4, unit: 4 },
  { steps: 12, count: 3, unit: 4 },
  { steps: 14, count: 7, unit: 8 },
  { steps: 10, count: 5, unit: 8 },
  { steps: 20, count: 5, unit: 4 },
  { steps: 18, count: 9, unit: 8 },
  { steps: 24, count: 12, unit: 8 },
];

export const FOUR_FOUR: Meter = { count: 4, unit: 4, grouping: null, confidence: 0 };
/** A bar length must repeat this much better than the current one to take over. */
const MARGIN = 0.1;
/** ... and repeat at least this well itself. */
const MIN_AGREEMENT = 0.6;
/** Lengths within this much of the best count as equally good. */
const TIE = 0.02;
/**
 * A bar length can be chosen once this many 16ths can be compared with the bar before (4/4, the default, always):
 * the same for every length, so a short bar cannot win only because a longer one has not been checked yet.
 */
const MIN_OVERLAP = 24;
/** A 12/8 or 5/4 bar needs its downbeat this much stronger than its middle; otherwise it is two short bars. */
const LONG_DOWNBEAT = 1.2;
/** Older bars count less: weight halves every 32 16ths (8 quarter notes), so a change of meter shows within a few bars. */
const HALF_LIFE = 32;
/** Bars that agree this well with the next one belong to the same run when finding where a new meter starts. */
const RUN_AGREEMENT = 0.5;
/** ... and across one odd bar (a fill), the bars either side of it must agree this well. */
const FILL_AGREEMENT = 0.8;

export const meterName = (m: Pick<Meter, 'count' | 'unit'>) => `${m.count}/${m.unit}`;
export const meterKey = (m: Meter) => `${meterName(m)}${m.grouping ? `:${m.grouping.join('+')}` : ''}`;
/** Quarter notes per counted beat: the beat unit is the time signature's lower number. */
export const quartersPerBeat = (m: Pick<Meter, 'unit'>) => 4 / m.unit;
export const barQuarters = (m: Pick<Meter, 'count' | 'unit'>) => (m.count * 4) / m.unit;

/** 16th steps (0-based) where a beat, or in x/8 a beat group, starts: 6/8 → [0, 6], 7/8 2+2+3 → [0, 4, 8]. */
export function beatStarts(m: Meter): number[] {
  if (m.unit === 4) return Array.from({ length: m.count }, (_, i) => i * 4);
  const groups = m.grouping ?? new Array(m.count).fill(1);
  const out: number[] = [];
  let e = 0;
  for (const g of groups) {
    out.push(e * (16 / m.unit));
    e += g;
  }
  return out;
}

export interface MeterReading {
  meter: Meter;
  /** 16th slot of the reading's first downbeat: the current one's when the bar length stays. */
  anchor: number;
}

/**
 * The meter over the onsets of the window [fromSlot, toSlot) (16th slots from bar 1 beat 1), given the current
 * reading and the slot of its first downbeat: another bar length must beat the current one by a margin, so
 * ambiguous material keeps its reading.
 */
export function detectMeter(onsets: MeterOnset[], fromSlot: number, toSlot: number, current: Meter, anchorSlot = 0): MeterReading {
  const span = toSlot - fromSlot;
  const none = { meter: { ...current, confidence: 0 }, anchor: anchorSlot };
  if (span <= 0 || !onsets.length) return none;
  // Dense signal per stream: max salience per 16th slot.
  const ids = new Map<number, number>();
  const marks: number[] = [];
  let first = toSlot;
  for (const o of onsets) {
    const s = Math.round(o.pos * 4);
    if (s < fromSlot || s >= toSlot) continue;
    let k = ids.get(o.stream);
    if (k === undefined) ids.set(o.stream, (k = ids.size));
    marks.push(k * span + (s - fromSlot));
    first = Math.min(first, s);
  }
  if (!marks.length) return none;
  const sig = new Float64Array(ids.size * span);
  for (let i = 0, j = 0; i < onsets.length; i++) {
    const s = Math.round(onsets[i].pos * 4);
    if (s < fromSlot || s >= toSlot) continue;
    const at = marks[j++];
    sig[at] = Math.max(sig[at], onsets[i].w);
  }
  const lo = first - fromSlot;
  const material = span - lo;
  const cells = [...new Set(marks)];
  const recency = Float64Array.from({ length: span }, (_, i) => 2 ** ((i - span) / HALF_LIFE));

  /** How well the streams agree with themselves one bar of P 16ths later, within slots [a, b). */
  const agreement = (P: number, a = lo, b = span): number => {
    let num = 0, den = 0;
    for (const c of cells) {
      const slot = c % span;
      if (slot < a || slot >= b) continue;
      const x = sig[c];
      if (slot + P < b) {
        const w = recency[slot + P];
        num += w * Math.min(x, sig[c + P]);
        den += (w * x) / 2;
      }
      if (slot - P >= a) den += (recency[slot] * x) / 2;
    }
    return den > 0 ? num / den : 0;
  };

  const cur = CANDIDATES.find((c) => c.steps === barSteps(current)) ?? CANDIDATES[0];
  const scored = CANDIDATES.filter((c) => c === CANDIDATES[0] || c === cur || material - c.steps >= MIN_OVERLAP).map((c) => ({ c, r: agreement(c.steps) }));
  const rCur = scored.find((x) => x.c === cur)!.r;
  // Among the equally good: the shortest that the current length is a multiple of (a 6/8 pattern also repeats in
  // 12/8), then the current, then the default, then the shortest.
  const choose = (pool: typeof scored) => {
    const top = Math.max(...pool.map((x) => x.r));
    const ties = pool.filter((x) => x.r >= top - TIE).sort((a, b) => a.c.steps - b.c.steps);
    return ties.find((x) => cur.steps % x.c.steps === 0) ?? ties.find((x) => x.c === CANDIDATES[0]) ?? ties[0];
  };
  /**
   * 12/8 and 5/4 are common multiples of shorter bars: a window holding 4/4 and then 3/4 repeats best every 6
   * quarters. They count only with a downbeat stronger than the bar's middle and when each half of the window
   * needs the long bar (no shorter length explains it as well).
   */
  const mod = (x: number, m: number) => ((x % m) + m) % m;
  /** Slot phase of the downbeat for a bar of P 16ths: the current one's, else the strongest position. */
  const phaseFor = (P: number): number => {
    if (P === cur.steps) return mod(anchorSlot, P);
    const p = fold(sig, ids.size, span, fromSlot, lo, P, 0);
    const top = Math.max(...p);
    const keep = mod(anchorSlot, P);
    return p[keep] >= top - 1e-9 ? keep : p.indexOf(top);
  };
  const longHolds = (L: number): boolean => {
    const p = fold(sig, ids.size, span, fromSlot, lo, L, phaseFor(L));
    if (p[0] < LONG_DOWNBEAT * p[L / 2]) return false;
    const mid = lo + Math.floor(material / 2);
    for (const [a, b] of [[lo, mid], [mid, span]]) {
      if (b - a - L < MIN_OVERLAP) continue;
      const rL = agreement(L, a, b);
      const short = scored.filter((x) => x.c.steps < L && b - a - x.c.steps >= MIN_OVERLAP).map((x) => agreement(x.c.steps, a, b));
      if (Math.max(0, ...short) >= rL - TIE) return false;
    }
    return true;
  };
  let pool = scored;
  let best = choose(pool);
  while (best.c !== cur && (best.c.steps === 20 || best.c.steps === 24) && !longHolds(best.c.steps)) {
    pool = pool.filter((x) => x !== best);
    best = choose(pool);
  }
  const shorter = cur.steps % best.c.steps === 0 && best.r >= rCur - TIE;
  const pick = best.c !== cur && (shorter || (best.r > rCur + MARGIN && best.r >= MIN_AGREEMENT)) ? best.c : cur;
  const rPick = scored.find((x) => x.c === pick)!.r;
  const rival = Math.max(0, ...scored.filter((x) => x.c.steps % pick.steps !== 0 && pick.steps % x.c.steps !== 0).map((x) => x.r));

  const phase = phaseFor(pick.steps);
  const profile = fold(sig, ids.size, span, fromSlot, lo, pick.steps, phase);
  let meter: Meter = { count: pick.count, unit: pick.unit, grouping: null, confidence: 0 };
  let inner = 1;
  if (pick.steps === 12) {
    // 3/4 has its strong positions on the quarters (16ths 0, 4, 8), 6/8 on the dotted quarters (0, 6).
    const simple = mean(profile, [4, 8]) - mean(profile, [2, 6, 10]);
    const compound = profile[6] - mean(profile, [2, 4, 8, 10]);
    const scale = mean(profile, [0, 2, 4, 6, 8, 10]) || 1;
    if (compound > simple) meter = { count: 6, unit: 8, grouping: [3, 3], confidence: 0 };
    inner = 0.5 + 0.5 * Math.min(1, Math.abs(compound - simple) / scale);
  } else if (pick.unit === 8) {
    meter.grouping = pick.count === 12 ? [3, 3, 3, 3] : grouping(profile, pick.count);
  } else if (pick.steps === 16 && twoFour(onsets, fromSlot + lo, toSlot, phase)) {
    meter = { count: 2, unit: 4, grouping: null, confidence: 0 };
  }
  const enough = Math.min(1, material / (4 * pick.steps));
  const clear = Math.min(1, Math.max(0, rPick - rival) / 0.3);
  meter.confidence = round2(enough * Math.min(1, rPick) * (0.5 + 0.5 * clear) * inner);
  if (pick === cur) return { meter, anchor: anchorSlot };

  // A new bar length starts at the first bar of the run that repeats in it, never before the current meter began.
  const P = pick.steps;
  const floor = Math.max(fromSlot + lo, anchorSlot);
  /** Agreement of the bar at slot a with the bar at slot b. */
  const barMatch = (a: number, b: number): number => {
    let num = 0, den = 0;
    for (let k = 0; k < ids.size; k++) {
      for (let i = 0; i < P; i++) {
        const x = sig[k * span + a - fromSlot + i];
        const y = sig[k * span + b - fromSlot + i];
        num += Math.min(x, y);
        den += (x + y) / 2;
      }
    }
    return den > 0 ? num / den : 0;
  };
  let d = phase + Math.floor((toSlot - P - phase) / P) * P;
  while (d - P >= floor) {
    if (barMatch(d - P, d) >= RUN_AGREEMENT) d -= P;
    // One odd bar (a fill) inside the run: the bar before it still repeats the bar after it.
    else if (d - 2 * P >= floor && barMatch(d - 2 * P, d) >= FILL_AGREEMENT) d -= 2 * P;
    else break;
  }
  if (d < floor) d += Math.ceil((floor - d) / P) * P;
  // The run reaches back to where the material starts: the new meter was there from the start.
  if (d - floor < P && floor === anchorSlot) d = anchorSlot;
  return { meter, anchor: d };
}

function barSteps(m: Meter): number {
  if (m.count === 2 && m.unit === 4) return 16;
  if (m.count === 6 && m.unit === 8) return 12;
  return (m.count * 16) / m.unit;
}

/** Salience per position in the bar, summed over streams and bars. */
function fold(sig: Float64Array, streams: number, span: number, fromSlot: number, lo: number, steps: number, phase: number): number[] {
  const out = new Array(steps).fill(0);
  for (let k = 0; k < streams; k++) {
    for (let i = lo; i < span; i++) {
      const x = sig[k * span + i];
      if (x) out[(((fromSlot + i - phase) % steps) + steps) % steps] += x;
    }
  }
  return out;
}

const mean = (p: number[], at: number[]) => at.reduce((a, i) => a + p[i], 0) / at.length;
const round2 = (x: number) => Math.round(x * 100) / 100;

/** Groups of 2 and 3 eighths: the one whose group starts carry the most weight (the first listed wins ties). */
function grouping(profile: number[], eighths: number): number[] {
  const options = compositions(eighths);
  const at = (e: number) => profile[2 * e];
  let best = options[0];
  let bestScore = -Infinity;
  for (const g of options) {
    const starts = new Set<number>();
    let e = 0;
    for (const n of g) {
      starts.add(e);
      e += n;
    }
    const on: number[] = [], off: number[] = [];
    for (let i = 0; i < eighths; i++) (starts.has(i) ? on : off).push(at(i));
    const score = on.reduce((a, b) => a + b, 0) / on.length - (off.length ? off.reduce((a, b) => a + b, 0) / off.length : 0);
    if (score > bestScore + 1e-9) {
      best = g;
      bestScore = score;
    }
  }
  return best;
}

/** Ways to split n eighths into 2s and 3s, the usual grouping first (5 = 3+2, 7 = 2+2+3, 9 = 3+3+3). */
function compositions(n: number): number[][] {
  const out: number[][] = [];
  const walk = (left: number, acc: number[]) => {
    if (left === 0) out.push(acc);
    else for (const p of [2, 3]) if (p <= left) walk(left - p, [...acc, p]);
  };
  walk(n, []);
  const usual: Record<number, string> = { 5: '3,2', 7: '2,2,3', 9: '3,3,3' };
  return out.sort((a, b) => Number(b.join() === usual[n]) - Number(a.join() === usual[n]));
}

/**
 * 2/4 rather than 4/4: a 2/4 bar also repeats every 4 quarters, so only the accents tell them apart. Accents on
 * every half note and nowhere else, carried by more than the kick (a rock beat's kick on 1 and 3 is still 4/4).
 */
function twoFour(onsets: MeterOnset[], fromSlot: number, toSlot: number, phase: number): boolean {
  const halves = Math.floor((toSlot - fromSlot) / 8);
  if (halves < 4) return false;
  const hit = new Set<number>();
  let other = false;
  for (const o of onsets) {
    if (!o.accent) continue;
    const s = Math.round(o.pos * 4);
    if (s < fromSlot || s >= toSlot) continue;
    if ((((s - phase) % 8) + 8) % 8 !== 0) return false;
    hit.add(Math.floor((s - phase) / 8));
    if (!o.kick) other = true;
  }
  return other && hit.size >= 0.75 * halves;
}
