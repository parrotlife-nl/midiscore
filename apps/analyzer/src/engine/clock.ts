/** Clock stability (Core spec §4.4): jitter and tempo accuracy on their live rows, the worse decides. */
import { clockJitter, intervalJitter, median, tempoAccuracy, verdict, worstVerdict, type VerdictResult } from '@miditools/core';

export interface ClockFigures {
  jitterMs: number | null;
  jitter: VerdictResult | null;
  tempoPpm: number | null;
  tempoAccuracy: VerdictResult | null;
  stability: VerdictResult | null;
  intervalSpread: { p50: number; p99: number } | null;
  bpm: number | null;
}

export const NO_CLOCK: ClockFigures = { jitterMs: null, jitter: null, tempoPpm: null, tempoAccuracy: null, stability: null, intervalSpread: null, bpm: null };

/** A gap this many median intervals long means the clock stopped; only the run after it is judged. */
const GAP_FACTOR = 4;

/** Pulses after the last gap (a stopped and restarted clock would break the line fit). */
export function lastRun(times: number[]): number[] {
  if (times.length < 3) return times;
  const iv: number[] = [];
  for (let i = Math.max(1, times.length - 200); i < times.length; i++) iv.push(times[i] - times[i - 1]);
  const med = median(iv);
  for (let i = times.length - 1; i > 0; i--) if (times[i] - times[i - 1] > GAP_FACTOR * med) return times.slice(i);
  return times;
}

export function clockFigures(pulses: number[], precisionFloorMs: number): ClockFigures {
  const times = lastRun(pulses);
  if (times.length < 3) return NO_CLOCK;
  const cj = clockJitter(times);
  const nominal = Math.round(cj.bpm * 2) / 2;
  const acc = tempoAccuracy(times, nominal);
  const opts = { samples: times.length, precisionFloorMs };
  const jitter = verdict('clock-jitter-live', cj.p99, opts);
  const accuracy = verdict('tempo-accuracy-live', acc.ppm, opts);
  const ij = intervalJitter(times);
  return {
    jitterMs: cj.p99,
    jitter,
    tempoPpm: acc.ppm,
    tempoAccuracy: accuracy,
    stability: worstVerdict([jitter, accuracy]),
    intervalSpread: { p50: ij.p50, p99: ij.p99 },
    bpm: cj.bpm,
  };
}
