/**
 * Clock follow (Timing §6.2): the follower's notes against the expected 16th (or beat) positions. The positions come
 * from the scheduled send times of the clock pulses actually sent (6 pulses per 16th, 24 per beat, counted from
 * Start), so a tempo step needs no special case.
 */
import { FOLLOW_OFFSET_FLAG_MS, THRESHOLDS, followSpread } from '@miditools/core';
import type { FollowRaw, FollowResult, Judgement } from '../types';
import { judgement, nothingJudgement, part } from './judge';

/** Index of the value in sorted `xs` nearest to `t`. */
export function nearestIndex(xs: readonly number[], t: number): number {
  let lo = 0;
  let hi = xs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (xs[mid]! < t) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0 && Math.abs(xs[lo - 1]! - t) <= Math.abs(xs[lo]! - t)) return lo - 1;
  return lo;
}

/** Expected note positions: every 6th (16th) or 24th (beat) pulse sent from Start on, the first one at Start. */
export function expectedPositions(raw: Pick<FollowRaw, 'clockSent' | 'startSent' | 'noteEvery'>): number[] {
  const every = raw.noteEvery === 'beat' ? 24 : 6;
  const pulses = raw.clockSent.filter((t) => t >= raw.startSent - 1e-6);
  return pulses.filter((_, i) => i % every === 0);
}

/** Notes in a rolling window when judging the tempo-change response. */
const WINDOW_NOTES = 4;

/**
 * Beats after the tempo step until the spread of a rolling window of notes is back within acceptable, and stays so
 * for the next two windows. Null when it never settles.
 */
export function tempoChangeResponse(times: readonly number[], offsets: readonly number[], stepAt: number, beatMs: number): number | null {
  const acceptable = THRESHOLDS['follow-spread'].acceptableUpper;
  const first = times.findIndex((t) => t >= stepAt);
  if (first < 0) return null;
  const ok = (i: number) => {
    const w = offsets.slice(i, i + WINDOW_NOTES);
    return w.length === WINDOW_NOTES && Math.max(...w) - Math.min(...w) <= acceptable;
  };
  for (let i = first; i + WINDOW_NOTES <= offsets.length; i++) {
    let settled = true;
    for (let k = i; k <= i + 2 * WINDOW_NOTES && k + WINDOW_NOTES <= offsets.length; k++) {
      if (!ok(k)) {
        settled = false;
        break;
      }
    }
    if (settled) return Math.max(0, Math.round(((times[i]! - stepAt) / beatMs) * 10) / 10);
  }
  return null;
}

export interface FollowOptions {
  floorMs: number;
  stoppedEarly: boolean;
}

/** Notes per 16th parity needed before an even/odd difference counts as swing. */
const SWING_MIN_NOTES = 16;
/** Smallest even/odd difference that counts as swing, in ms: below it, it is too small to hear as swing. */
const SWING_MIN_MS = 3;
/** ...and in multiples of the precision floor, so timestamp coarseness alone never reads as swing. */
const SWING_MIN_FLOORS = 3;

/**
 * Swing: odd 16ths sit a steady amount after (or before) the even ones, further apart than either group spreads.
 * Returns that amount, or null for a straight pattern.
 */
export function swing(offsets: readonly number[], slots: readonly number[], floorMs: number): number | null {
  const even = offsets.filter((_, i) => slots[i]! % 2 === 0);
  const odd = offsets.filter((_, i) => slots[i]! % 2 === 1);
  if (even.length < SWING_MIN_NOTES || odd.length < SWING_MIN_NOTES) return null;
  const e = followSpread(even);
  const o = followSpread(odd);
  const d = o.offset - e.offset;
  return Math.abs(d) >= Math.max(SWING_MIN_MS, SWING_MIN_FLOORS * floorMs) && Math.abs(d) > Math.max(e.spread, o.spread) ? d : null;
}

export function analyzeFollow(raw: FollowRaw, o: FollowOptions): { result: FollowResult; judgement: Judgement } {
  const expected = expectedPositions(raw);
  const notes = [...raw.notes].sort((a, b) => a - b);
  if (notes.length === 0 || expected.length === 0) {
    const result: FollowResult = { test: 'clock-follow', notes: 0, offset: 0, offsetFlagged: false, spread: 0, sd: 0, startResponse: null, offsets: [] };
    if (raw.tempoStepAt !== undefined) result.tempoChangeBeats = null;
    return {
      result,
      judgement: nothingJudgement(
        'no notes came back from the device',
        o.stoppedEarly,
        'No notes came in: set the device to follow external clock, let its pattern play a note every ' +
          `${raw.noteEvery === 'beat' ? 'beat' : '16th'} to MIDI out, and check both cables.`,
      ),
    };
  }
  const slots = notes.map((t) => nearestIndex(expected, t));
  const offsets = notes.map((t, i) => t - expected[slots[i]!]!);
  const swingMs = raw.noteEvery === '16th' ? swing(offsets, slots, o.floorMs) : null;
  // With swing, every second 16th is late on purpose: offset and spread are judged with it taken out.
  const straight = swingMs === null ? offsets : offsets.map((v, i) => (slots[i]! % 2 === 1 ? v - swingMs : v));
  const s = followSpread(straight);
  const result: FollowResult = {
    test: 'clock-follow',
    notes: notes.length,
    offset: s.offset,
    offsetFlagged: Math.abs(s.offset) > FOLLOW_OFFSET_FLAG_MS,
    spread: s.spread,
    sd: s.sd,
    startResponse: notes[0]! - raw.startSent,
    offsets: notes.map((t, i) => [t - raw.startSent, offsets[i]!]),
  };
  if (swingMs !== null) result.swingMs = swingMs;
  if (raw.tempoStepAt !== undefined) {
    const after = raw.clockSent.filter((t) => t >= raw.tempoStepAt!);
    const beatMs = after.length >= 2 ? ((after[after.length - 1]! - after[0]!) / (after.length - 1)) * 24 : 500;
    result.tempoChangeBeats = tempoChangeResponse(notes, straight, raw.tempoStepAt, beatMs);
  }
  const parts = [part('follow-spread', s.spread, { samples: notes.length, floorMs: o.floorMs, stoppedEarly: o.stoppedEarly })];
  const advice: string[] = [];
  if (swingMs !== null) {
    advice.push(
      `Every second 16th comes ${Math.round(Math.abs(swingMs))} ms ${swingMs > 0 ? 'after' : 'before'} the straight grid: swing (shuffle) is on in the device's pattern. ` +
        'Offset and spread are measured with it taken out; turn shuffle off for a straight measurement.',
    );
  }
  const shift = Math.round(s.offset);
  // A constant offset of a couple of ms or more is worth compensating, flagged or not.
  if (Math.abs(shift) >= 2) {
    advice.push(
      `The device plays ${Math.abs(shift)} ms ${shift > 0 ? 'late' : 'early'} when slaved: ` +
        `delay its track by ${shift > 0 ? '−' : '+'}${Math.abs(shift)} ms.`,
    );
  }
  if (parts[0]!.result.verdict === 'loose') advice.push('Its timing wobbles when slaved: try a direct port instead of a hub, or let it be the master.');
  if (result.tempoChangeBeats === null) advice.push('It never settled after the tempo change: check that it follows clock, not its own tempo.');
  return { result, judgement: judgement(parts, o.stoppedEarly, advice) };
}
