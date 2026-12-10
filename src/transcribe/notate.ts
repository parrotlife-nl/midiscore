/** Note values, ties and rests inside a bar (proposal §6.5). All positions in ticks relative to the bar start. */
import type { Meter } from '../model/raw';
import { beatTicks, isCompound, type Duration } from '../model/score';
import { isTriplet, type BeatGrid } from './quantize';

export interface Piece {
  at: number; // relative to bar
  len: number;
  dur: Duration;
  /** tuplet group key (beat start) when inside a triplet beat */
  tuplet?: { actual: number; normal: number; group: string };
}

interface Val {
  len: number;
  base: number;
  dots: number;
}

const STRAIGHT: Val[] = [
  { len: 2880, base: 1, dots: 1 },
  { len: 1920, base: 1, dots: 0 },
  { len: 1440, base: 2, dots: 1 },
  { len: 960, base: 2, dots: 0 },
  { len: 720, base: 4, dots: 1 },
  { len: 480, base: 4, dots: 0 },
  { len: 360, base: 8, dots: 1 },
  { len: 240, base: 8, dots: 0 },
  { len: 120, base: 16, dots: 0 },
  { len: 60, base: 32, dots: 0 },
];

const TRIPLET: Val[] = [
  { len: 320, base: 4, dots: 0 },
  { len: 160, base: 8, dots: 0 },
  { len: 80, base: 16, dots: 0 },
];

export interface BarContext {
  meter: Meter;
  length: number;
  /** beats of this bar with their grid, positions relative to bar start */
  beats: { start: number; length: number; grid: string }[];
}

export function barContext(meter: Meter, length: number, barStart: number, beats: BeatGrid[]): BarContext {
  const own = beats
    .filter((b) => b.start >= barStart && b.start < barStart + length)
    .map((b) => ({ start: b.start - barStart, length: b.length, grid: b.grid }));
  if (!own.length) {
    const B = beatTicks(meter);
    for (let s = 0; s < length; s += B) own.push({ start: s, length: Math.min(B, length - s), grid: '16' });
  }
  return { meter, length, beats: own };
}

function beatOf(ctx: BarContext, p: number) {
  for (const b of ctx.beats) if (p >= b.start && p < b.start + b.length) return b;
  return ctx.beats[ctx.beats.length - 1];
}

/** Does a straight value of length v starting at p obey the alignment rules? */
function straightOk(ctx: BarContext, p: number, v: Val, kind: 'note' | 'rest', drum: boolean): boolean {
  const { meter, length } = ctx;
  const e = p + v.len;
  if (e > length) return false;
  // A straight value must not end strictly inside a triplet beat (nor start inside one).
  const bStart = beatOf(ctx, p);
  if (isTriplet(bStart.grid) && !(p === bStart.start)) return false;
  if (e < length) {
    const bEnd = beatOf(ctx, e);
    if (isTriplet(bEnd.grid) && e !== bEnd.start) return false;
  }
  const B = beatTicks(meter);
  const withinBeat = Math.floor(p / B) === Math.floor((e - 1) / B);
  if (kind === 'rest') {
    if (v.dots) return isCompound(meter) && v.len === B && p % B === 0;
    if (isCompound(meter)) {
      if (v.len >= 960) return false;
      return withinBeat && p % v.len === 0;
    }
    if (v.len === 1920) return false; // whole-bar rests are measure rests
    return p % v.len === 0 && (v.len <= B || p % B === 0);
  }
  if (drum && v.len === 1440 && !isCompound(meter)) return false;
  if (isCompound(meter)) {
    if (v.len === 2880) return p === 0;
    if (v.len === 1920 || v.len === 960) return false;
    if (v.len === 1440) return p % 1440 === 0;
    if (v.len === B) return p % B === 0;
    return withinBeat && p % Math.min(v.len, 120) === 0;
  }
  if (v.len === 2880) return false;
  if (v.len === 1920 || v.len === 1440) return p === 0;
  const fourFour = meter.count === 4 && meter.unit === 4;
  if (fourFour && v.len >= 720 && p < 960 && e > 960) return false; // never hide beat 3
  if (v.len === 960) return p % 960 === 0 || (meter.count === 3 && meter.unit === 4 && p === 480);
  if (v.len === 720) return p % 240 === 0;
  if (v.len === 480 && B >= 480) return p % 240 === 0;
  if (v.len > B) return p % B === 0;
  return withinBeat && p % Math.min(v.len, 120) === 0;
}

function tripletPieces(ctx: BarContext, p: number, e: number, kind: 'note' | 'rest'): Piece | null {
  const b = beatOf(ctx, p);
  if (!isTriplet(b.grid)) return null;
  if (p === b.start && e >= b.start + b.length) return null; // whole beat: straight value
  const off = p - b.start;
  const room = Math.min(e, b.start + b.length) - p;
  for (const v of TRIPLET) {
    if (v.len > room) continue;
    if (v.len === 320 && off % 160 !== 0) continue;
    if (kind === 'rest' && off % v.len !== 0 && v.len > 80) continue;
    if (off % 80 !== 0) continue;
    const tuplet = b.grid === '16t' ? { actual: 6, normal: 4, group: `b${b.start}` } : { actual: 3, normal: 2, group: `b${b.start}` };
    return { at: p, len: v.len, dur: { base: v.base, dots: v.dots, tuplet }, tuplet };
  }
  return null;
}

/**
 * Split [start, end) into notatable values, left to right, largest properly aligned value first.
 * For drum notes only the first value is used (the rest becomes rests, handled by the caller).
 */
export function splitSpan(ctx: BarContext, start: number, end: number, kind: 'note' | 'rest', drum = false): Piece[] {
  const out: Piece[] = [];
  let p = start;
  let guard = 0;
  while (p < end && guard++ < 200) {
    const tp = tripletPieces(ctx, p, end, kind);
    if (tp) {
      out.push(tp);
      p += tp.len;
      continue;
    }
    let chosen: Val | null = null;
    for (const v of STRAIGHT) {
      if (v.len > end - p) continue;
      if (straightOk(ctx, p, v, kind, drum)) {
        chosen = v;
        break;
      }
    }
    if (!chosen) {
      // Fallback: smallest value that fits (keeps the bar's total right even for odd positions).
      const fit = [...STRAIGHT].reverse().find((v) => v.len <= end - p);
      if (!fit) break;
      chosen = fit;
    }
    out.push({ at: p, len: chosen.len, dur: { base: chosen.base, dots: chosen.dots } });
    p += chosen.len;
  }
  return out;
}
