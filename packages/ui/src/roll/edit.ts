/**
 * The maths behind the roll's mouse edits: how far a drag moves notes, where a resize ends, the span of a drawn
 * note, velocities from the velocity lane, and loops from the ruler. Pure, so every gesture's outcome is testable
 * without a canvas.
 */
import { VEL_H, barRange, firstVisible, tickToX, xToTick, type RollBar, type RollLayout, type RollNote } from './model';

/** One change the user asked for; the host applies it to its own data. */
export type RollEdit =
  /** Shift a note by `dt` ticks and `dp` semitones; its length stays. */
  | { kind: 'move'; id: string; dt: number; dp: number }
  /** Set a note's end tick. */
  | { kind: 'resize'; id: string; end: number }
  | { kind: 'velocity'; id: string; vel: number }
  | { kind: 'delete'; id: string }
  /** A new note; the host gives it an id. */
  | { kind: 'add'; track: number; ch: number; pitch: number; vel: number; start: number; end: number };

/** A note count for labels: "note" or "3 notes". */
export const notesWord = (n: number): string => (n === 1 ? 'note' : `${n} notes`);

const clampVel = (v: number) => Math.max(1, Math.min(127, Math.round(v)));
const snap = (tick: number, step: number, free: boolean) => (free || !step ? Math.round(tick) : Math.round(tick / step) * step);

/**
 * Time and pitch offsets of a move drag. The anchor (the pressed note) lands on the grid unless `free`; nothing
 * moves before tick 0 or outside 0–127. `pitch` is the row under the pointer in the anchor's lane, so a drum note
 * only ever lands on a drum row the lane has.
 */
export function moveDelta(anchor: RollNote, notes: readonly RollNote[], dTicks: number, pitch: number, step: number, free: boolean): { dt: number; dp: number } {
  let dt = snap(anchor.start + dTicks, step, free) - anchor.start;
  let lo = 127;
  let hi = 0;
  let minStart = anchor.start;
  for (const n of notes) {
    minStart = Math.min(minStart, n.start);
    lo = Math.min(lo, n.pitch);
    hi = Math.max(hi, n.pitch);
  }
  dt = Math.max(dt, -minStart);
  const dp = notes.length ? Math.max(-lo, Math.min(127 - hi, pitch - anchor.pitch)) : pitch - anchor.pitch;
  return { dt: dt || 0, dp: dp || 0 };
}

/**
 * New ends of a resize drag: the anchor's end follows the pointer (on the grid unless `free`) and every note changes
 * by the same amount, never shorter than one grid step, or 1 tick when snapping is off.
 */
export function resizeEnds(anchor: RollNote, notes: readonly RollNote[], dTicks: number, step: number, free: boolean): number[] {
  const dEnd = snap(anchor.end + dTicks, step, free) - anchor.end;
  const min = free || !step ? 1 : step;
  return notes.map((n) => Math.max(n.start + min, n.end + dEnd));
}

/**
 * Span of a drawn note from the press tick to the pointer tick (`to` undefined while it hasn't moved). It starts on
 * the grid line at or before the press and ends on the one at or after the pointer, at least one step long; with
 * snapping off it is free to the tick, and a click gives a sixteenth.
 */
export function drawSpan(from: number, to: number | undefined, step: number, free: boolean, ppq: number): [number, number] {
  const off = free || !step;
  const start = Math.max(0, off ? Math.round(from) : Math.floor(from / step) * step);
  if (to === undefined) return [start, start + (off ? step || ppq / 4 : step)];
  const end = off ? Math.round(to) : Math.ceil(to / step) * step;
  return [start, Math.max(start + (off ? 1 : step), end)];
}

/** Velocity at y in the velocity lane, whose top is `top`: the bars' baseline is 1, near the top 127. */
export const velFromY = (y: number, top: number): number => clampVel(((top + VEL_H - 4 - y) / (VEL_H - 10)) * 127);

/** The velocity bar nearest to x within 5 pixels, a selected one on a tie; bars stand at their notes' starts. */
export function velBarAt(v: RollLayout, x: number, selected: ReadonlySet<string>): RollNote | null {
  const t = xToTick(v, x);
  const reach = 10 / v.ppt;
  let best: RollNote | null = null;
  let bd = 5;
  for (const l of v.lanes)
    for (let i = firstVisible(l, t - reach); i < l.notes.length; i++) {
      const n = l.notes[i];
      if (n.start > t + reach) break;
      const dx = Math.abs(tickToX(v, n.start) + 1.5 - x);
      if (dx < bd || (dx === bd && selected.has(n.id))) {
        best = n;
        bd = dx;
      }
    }
  return best;
}

/**
 * Velocities a line drawn across the velocity lane sets: every note of `pool` starting between the line's ends gets
 * the line's height at its start, clamped to 1–127.
 */
export function velocityLine(pool: readonly RollNote[], t0: number, v0: number, t1: number, v1: number): { id: string; vel: number }[] {
  const [a, b] = t0 <= t1 ? [t0, t1] : [t1, t0];
  return pool.filter((n) => n.start >= a && n.start <= b).map((n) => ({ id: n.id, vel: clampVel(v0 + ((v1 - v0) * (n.start - t0)) / (t1 - t0 || 1)) }));
}

/** The bar line nearest to a tick, so loop edges always sit on bar lines. */
export function barEdgeNear(bars: readonly RollBar[], tick: number): number {
  let best = 0;
  for (const b of bars) {
    for (const edge of [b.tick, b.tick + b.len]) if (Math.abs(edge - tick) < Math.abs(best - tick)) best = edge;
    if (b.tick > tick + b.len) break;
  }
  return best;
}

/** The loop a drag along the ruler sets: whole bars covering both ends. */
export const loopFromDrag = (bars: RollBar[], t0: number, t1: number): [number, number] => barRange(bars, [Math.max(0, Math.min(t0, t1)), Math.max(0, t0, t1)]);

/**
 * A loop with one edge (0 start, 1 end) dragged to the bar line nearest `tick`. An edge dragged past the other one
 * swaps roles, so the loop never turns inside out; the returned edge is the one still held.
 */
export function moveLoopEdge(bars: readonly RollBar[], loop: [number, number], edge: 0 | 1, tick: number): { loop: [number, number]; edge: 0 | 1 } {
  const t = barEdgeNear(bars, tick);
  const other = loop[1 - edge];
  if (t === other) return { loop, edge };
  return { loop: [Math.min(t, other), Math.max(t, other)], edge: t < other ? 0 : 1 };
}

