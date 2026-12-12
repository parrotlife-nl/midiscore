/**
 * Precision self-test (Timing §7): the input floor from the timestamps of a burst of incoming messages (core's
 * timestamp-resolution measurement), and the output scheduling jitter from Timing's own clock through a loopback:
 * the returned pulses against a straight line, since they were scheduled exactly on one.
 */
import { clockJitter, measureTimestampResolution, type OutputSchedulingResult, type PrecisionResult } from '@miditools/core';
import { classifyPulses } from './clock';

/**
 * The input floor: core's timestamp resolution, raised to the 1 ms grid when the own clock's returned pulses show
 * one. Windows hands MIDI input times over in whole milliseconds, shifted by a fraction and slowly drifting, which
 * core's grid check (on the burst timestamps) does not see; the gaps between pulses do sit on whole milliseconds.
 */
export function inputPrecision(eventTimestamps: readonly number[], pulses: readonly number[] = [], browser?: string): PrecisionResult {
  const r = measureTimestampResolution({ eventTimestamps, browser });
  const grid = inputGridMs(pulses);
  if (grid === undefined || grid <= r.floorMs) return r;
  return { ...r, floorMs: grid, inputQuantumMs: Math.max(grid, r.inputQuantumMs ?? 0) };
}

/** Pulse gaps needed to call a grid, and the share of them that must sit on whole milliseconds. */
const GRID_MIN_GAPS = 50;
const GRID_SHARE = 0.9;
/** Distance from a whole ms that still counts as on it: the 0.1 ms timestamp coarsening plus the slow drift. */
const GRID_TOLERANCE_MS = 0.15;

/** 1 when the gaps between pulses sit on whole milliseconds (an input grid), otherwise undefined. */
export function inputGridMs(pulses: readonly number[]): number | undefined {
  if (pulses.length <= GRID_MIN_GAPS) return undefined;
  // A tempo whose pulse gap is itself a whole number of ms sits on the grid with or without one: can't tell.
  const mean = (pulses[pulses.length - 1]! - pulses[0]!) / (pulses.length - 1);
  if (Math.abs(mean - Math.round(mean)) <= 0.05) return undefined;
  let on = 0;
  for (let i = 1; i < pulses.length; i++) {
    const gap = pulses[i]! - pulses[i - 1]!;
    if (Math.abs(gap - Math.round(gap)) <= GRID_TOLERANCE_MS) on++;
  }
  return on / (pulses.length - 1) >= GRID_SHARE ? 1 : undefined;
}

/** Null when too few pulses came back to fit a line. */
export function outputScheduling(pulses: readonly number[], browser?: string): OutputSchedulingResult | null {
  const c = classifyPulses(pulses);
  if (c.times.length < 3) return null;
  const cj = clockJitter(c.times, c.pulseNumbers);
  const result: OutputSchedulingResult = {
    floorMs: cj.p99,
    p50Ms: cj.p50,
    p99Ms: cj.p99,
    maxMs: cj.max,
    samples: c.times.length,
    method: 'loopback',
  };
  if (browser !== undefined) result.browser = browser;
  return result;
}
