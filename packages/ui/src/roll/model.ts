/**
 * Layout, timing and hit-testing for the editable piano roll: lanes per track and channel, bars from the meter map,
 * grid steps, note names, and which note sits under a point. No DOM here, so all of it runs in tests.
 */

/** Height of a lane's name strip, in pixels. */
export const HEADER_H = 18;
/** Row height of a piano lane at zoom 1. */
export const ROW_H = 8;
/** Row height of a drum lane at zoom 1: taller, since each row carries a voice name. */
export const DRUM_ROW_H = 16;
/** Width of the name column on the left. */
export const LABEL_W = 132;
/** Height of the bar ruler on top. */
export const RULER_H = 20;
/** Height of the velocity lane at the bottom. */
export const VEL_H = 64;

/** A note as the roll sees it, in ticks; `id` is the host's identity for it, which selection follows. */
export interface RollNote {
  id: string;
  track: number;
  /** MIDI channel 0–15; channel 10 (9) is drawn as a drum lane. */
  ch: number;
  pitch: number;
  vel: number;
  start: number;
  end: number;
}

/** A meter change: `count` beats of 1/`unit` from `tick` on (the same shape as core's Meter). */
export interface RollMeter {
  tick: number;
  count: number;
  unit: number;
}

/** Everything the roll draws. */
export interface RollData {
  notes: RollNote[];
  ppq: number;
  /** Meter changes in tick order; the first should sit at tick 0. */
  meters: RollMeter[];
  /** Length of the music in ticks: the grid ends here (rounded up to its bar). */
  length: number;
  /** Name per track index; lanes add the channel to it. */
  trackNames: string[];
  /** Another version's notes (the original, say), drawn faint underneath when the overlay is on. */
  ghost?: RollNote[];
}

/** Voice name of a drum note on a channel, or undefined to fall back to the note name. */
export type DrumNamer = (pitch: number, ch: number) => string | undefined;

/** One lane: the notes of one track on one channel, with a row per pitch. */
export interface RollLane {
  track: number;
  ch: number;
  name: string;
  drum: boolean;
  /** Pitch of each row, top row first. */
  rows: number[];
  rowOf: Map<number, number>;
  rowH: number;
  /** Top of the lane (its header) in content pixels, from the top of the lane area. */
  y: number;
  height: number;
  /** The lane's notes in start order. */
  notes: RollNote[];
  /** Longest note, so a visible-range search can start early enough. */
  maxLen: number;
}

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
/** Note name with octave, middle C (60) = C4. */
export const noteName = (p: number): string => `${NAMES[p % 12]}${Math.floor(p / 12) - 1}`;
/** Whether a pitch is a black key, for shading piano rows. */
export const isBlackKey = (p: number): boolean => [1, 3, 6, 8, 10].includes(p % 12);
/** Name of a row: the voice name in a drum lane when the namer knows it, else the note name. */
export const rowName = (pitch: number, ch: number, drum: boolean, drumName?: DrumNamer): string => (drum ? drumName?.(pitch, ch) : undefined) ?? noteName(pitch);

const DRUM_CH = 9;

/** One lane per track and channel that holds notes; drum lanes list only the drum sounds they use. */
export function rollLanes(notes: RollNote[], trackNames: string[], vzoom = 1): RollLane[] {
  const groups = new Map<number, RollNote[]>();
  for (const n of notes) {
    const k = n.track * 16 + n.ch;
    const g = groups.get(k);
    if (g) g.push(n);
    else groups.set(k, [n]);
  }
  const lanes: RollLane[] = [];
  let y = 0;
  for (const k of [...groups.keys()].sort((a, b) => a - b)) {
    const ns = groups.get(k)!.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
    const { track, ch } = ns[0];
    const drum = ch === DRUM_CH;
    let rows: number[];
    if (drum) rows = [...new Set(ns.map((n) => n.pitch))].sort((a, b) => b - a);
    else {
      let lo = 127;
      let hi = 0;
      for (const n of ns) {
        lo = Math.min(lo, n.pitch);
        hi = Math.max(hi, n.pitch);
      }
      // Two rows of room around the music, and at least an octave, so a lane never looks cramped.
      lo = Math.max(0, lo - 2);
      hi = Math.min(127, hi + 2);
      while (hi - lo < 11) {
        if (hi < 127) hi++;
        if (hi - lo < 11 && lo > 0) lo--;
      }
      rows = [];
      for (let p = hi; p >= lo; p--) rows.push(p);
    }
    const rowH = Math.round((drum ? DRUM_ROW_H : ROW_H) * vzoom);
    let maxLen = 0;
    for (const n of ns) maxLen = Math.max(maxLen, n.end - n.start);
    const tname = trackNames[track] || `Track ${track + 1}`;
    const height = HEADER_H + rows.length * rowH + 4;
    lanes.push({ track, ch, name: `${tname} · Ch ${ch + 1}${drum ? ' drums' : ''}`, drum, rows, rowOf: new Map(rows.map((p, i) => [p, i])), rowH, y, height, notes: ns, maxLen });
    y += height;
  }
  return lanes;
}

/** First index in a lane's start-sorted notes whose note may still sound at `tick`. */
export function firstVisible(lane: RollLane, tick: number): number {
  const from = tick - lane.maxLen;
  let lo = 0;
  let hi = lane.notes.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (lane.notes[m].start < from) lo = m + 1;
    else hi = m;
  }
  return lo;
}

/** One bar of the grid. */
export interface RollBar {
  tick: number;
  /** 1-based bar number. */
  n: number;
  len: number;
  beats: number;
  beatLen: number;
}

/** Bars from the meter map up to the end of the music; the last bar ends at or after `length`. */
export function rollBars(meters: RollMeter[], ppq: number, length: number): RollBar[] {
  const ms = meters.length ? meters : [{ tick: 0, count: 4, unit: 4 }];
  const bars: RollBar[] = [];
  let n = 1;
  for (let i = 0; i < ms.length; i++) {
    const m = ms[i];
    const beatLen = (ppq * 4) / m.unit;
    const len = m.count * beatLen;
    const stop = Math.min(ms[i + 1]?.tick ?? Infinity, Math.max(length, 1));
    for (let t = m.tick; t < stop; t += len) {
      bars.push({ tick: t, n: n++, len, beats: m.count, beatLen });
      if (bars.length > 100_000) return bars;
    }
    if (stop >= length) break;
  }
  return bars;
}

/** The bar holding a tick (binary search); undefined when there are no bars. */
export function barAt(bars: RollBar[], tick: number): RollBar | undefined {
  let lo = 0;
  let hi = bars.length - 1;
  while (lo < hi) {
    const m = (lo + hi + 1) >> 1;
    if (bars[m].tick <= tick) lo = m;
    else hi = m - 1;
  }
  return bars[lo];
}

/** bar:beat:tick, all 1-based except ticks. */
export function bbt(bars: RollBar[], tick: number): string {
  const b = barAt(bars, tick);
  if (!b) return `1:1:${tick}`;
  const inBar = tick - b.tick;
  const beat = Math.floor(inBar / b.beatLen);
  return `${b.n + Math.floor(beat / b.beats)}:${(beat % b.beats) + 1}:${Math.round(inBar - beat * b.beatLen)}`;
}

/** A tick range widened to whole bars, for loops that sit on bar lines. */
export function barRange(bars: RollBar[], range: [number, number]): [number, number] {
  let a = 0;
  let b = range[1];
  for (const bar of bars) {
    if (bar.tick <= range[0]) a = bar.tick;
    if (bar.tick < range[1]) b = bar.tick + bar.len;
  }
  return [a, bars.length ? Math.max(b, a + 1) : b];
}

/** Grid choices as [value, label]. */
export const ROLL_GRIDS: [string, string][] = [
  ['1/4', '1/4'],
  ['1/8', '1/8'],
  ['1/16', '1/16'],
  ['1/32', '1/32'],
  ['1/8T', '1/8 triplets'],
  ['1/16T', '1/16 triplets'],
  ['off', 'Off'],
];

/** Grid step in ticks, or 0 when snapping is off. */
export function gridTicks(grid: string, ppq: number): number {
  const m = /^1\/(\d+)(T?)$/.exec(grid);
  if (!m) return 0;
  const t = (ppq * 4) / Number(m[1]);
  return m[2] ? (t * 2) / 3 : t;
}

/** A tick on the nearest grid step, or on the nearest whole tick when `step` is 0. */
export const snapTo = (tick: number, step: number): number => (step > 0 ? Math.round(tick / step) * step : Math.round(tick));

// ── geometry ──

/**
 * Where the lanes sit on screen: pixels per tick and the scroll offsets. Coordinates are relative to the roll's
 * scroll area: the ruler on top, the name column on the left.
 */
export interface RollLayout {
  lanes: RollLane[];
  /** Pixels per tick. */
  ppt: number;
  scrollX: number;
  scrollY: number;
}

/** A rectangle in pixels. */
export interface RollRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Screen x of a tick. */
export const tickToX = (v: RollLayout, tick: number): number => LABEL_W + tick * v.ppt - v.scrollX;
/** Tick at a screen x (fractional). */
export const xToTick = (v: RollLayout, x: number): number => (x - LABEL_W + v.scrollX) / v.ppt;
/** Top of a lane (its header) on screen. */
export const laneTop = (v: RollLayout, l: RollLane): number => RULER_H + l.y - v.scrollY;
/** Top of a row of a lane on screen. */
export const rowY = (v: RollLayout, l: RollLane, row: number): number => laneTop(v, l) + HEADER_H + row * l.rowH;

/** The lane under y, header included. */
export function laneAt(v: RollLayout, y: number): RollLane | null {
  const cy = y - RULER_H + v.scrollY;
  for (const l of v.lanes) if (cy >= l.y && cy < l.y + l.height) return l;
  return null;
}

/** Pitch of the row under y in a lane, clamped to the lane's rows. */
export function pitchAt(v: RollLayout, l: RollLane, y: number): number {
  const row = Math.floor((y - laneTop(v, l) - HEADER_H) / l.rowH);
  return l.rows[Math.max(0, Math.min(l.rows.length - 1, row))];
}

/** The lane that draws a note, by its track and channel. */
export const laneOf = (v: RollLayout, n: { track: number; ch: number }): RollLane | undefined => v.lanes.find((l) => l.track === n.track && l.ch === n.ch);

/** Where a note is drawn, or null when its lane has no row for it (a ghost drum sound the edited file dropped). */
export function noteRect(v: RollLayout, n: Omit<RollNote, 'id' | 'vel'>): RollRect | null {
  const l = laneOf(v, n);
  if (!l) return null;
  const row = l.rowOf.get(n.pitch);
  // A piano lane clamps a pitch outside its range to the edge row rather than hiding it.
  const r = row ?? (l.drum ? -1 : Math.max(0, Math.min(l.rows.length - 1, l.rows[0] - n.pitch)));
  if (r < 0) return null;
  const x0 = tickToX(v, n.start);
  const x1 = tickToX(v, n.end);
  return { x: x0, y: rowY(v, l, r) + 1, w: Math.max(3, x1 - x0 - 1), h: l.rowH - 1 };
}

/** The note under a point, the latest-starting one when several overlap; short notes get 4 pixels to be clickable. */
export function noteAt(v: RollLayout, x: number, y: number): RollNote | null {
  if (x < LABEL_W || y < RULER_H) return null;
  const l = laneAt(v, y);
  if (!l || y - laneTop(v, l) < HEADER_H) return null;
  const row = Math.floor((y - laneTop(v, l) - HEADER_H) / l.rowH);
  if (row < 0 || row >= l.rows.length) return null;
  const p = l.rows[row];
  let hit: RollNote | null = null;
  for (let i = firstVisible(l, xToTick(v, x - 4)); i < l.notes.length; i++) {
    const n = l.notes[i];
    if (tickToX(v, n.start) > x) break;
    if (n.pitch !== p) continue;
    if (x <= Math.max(tickToX(v, n.end), tickToX(v, n.start) + 4)) hit = n;
  }
  return hit;
}

/** Every note whose drawn rectangle touches the box between two corners, across lanes. */
export function notesInBox(v: RollLayout, x0: number, y0: number, x1: number, y1: number): RollNote[] {
  const [xa, xb] = [Math.min(x0, x1), Math.max(x0, x1)];
  const [ya, yb] = [Math.min(y0, y1), Math.max(y0, y1)];
  const ta = xToTick(v, xa);
  const tb = xToTick(v, xb);
  const out: RollNote[] = [];
  for (const l of v.lanes) {
    const top = laneTop(v, l);
    if (top > yb || top + l.height < ya) continue;
    for (let i = firstVisible(l, ta); i < l.notes.length; i++) {
      const n = l.notes[i];
      if (n.start > tb) break;
      if (n.end < ta) continue;
      const r = noteRect(v, n);
      if (r && r.x <= xb && r.x + r.w >= xa && r.y <= yb && r.y + r.h >= ya) out.push(n);
    }
  }
  return out;
}

/** Notes a click in the name column picks: the whole lane on its header, else the notes of the row. */
export function notesAtLabel(v: RollLayout, y: number): RollNote[] {
  const l = laneAt(v, y);
  if (!l) return [];
  if (y - laneTop(v, l) < HEADER_H) return l.notes;
  const p = pitchAt(v, l, y);
  return l.notes.filter((n) => n.pitch === p);
}
