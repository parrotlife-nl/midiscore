/**
 * Precision self-test (Timing §7): the input floor from the timestamps of a burst of incoming messages (core's
 * timestamp-resolution measurement), and the output scheduling jitter from Timing's own clock through a loopback:
 * the returned pulses against a straight line, since they were scheduled exactly on one.
 */
import { clockJitter, measureTimestampResolution, type OutputSchedulingResult, type PrecisionResult } from '@miditools/core';
import { classifyPulses } from './clock';

/** The input floor: core's timestamp resolution, including the grid input stamps sit on (Windows: whole ms + a fraction). */
export function inputPrecision(eventTimestamps: readonly number[], browser?: string): PrecisionResult {
  return measureTimestampResolution({ eventTimestamps, browser });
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
