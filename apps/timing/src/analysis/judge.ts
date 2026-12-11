/**
 * Turning statistics into a Judgement (Timing §8): one verdict per part from core's threshold rows, the worse part
 * decides, and a run stopped early reads short whatever its value (core's verdict only knows the sample count).
 */
import { verdict, worstVerdict, type MeasurementId, type ScaleWord, type VerdictResult } from '@miditools/core';
import type { Judgement } from '../types';

export interface PartOptions {
  samples: number;
  floorMs: number;
  stoppedEarly: boolean;
  /** A counted fault kept out of the statistic that makes the part loose (dropped or extra pulses). */
  forcedLoose?: string;
}

const SCALE: readonly string[] = ['tight', 'acceptable', 'loose'];

/** The verdict of one part. A counted fault stays loose even when stopped early: more samples cannot undo it. */
export function part(measurement: MeasurementId, value: number, o: PartOptions): { measurement: string; result: VerdictResult } {
  const r = verdict(measurement, value, { samples: o.samples, precisionFloorMs: o.floorMs, forcedLoose: o.forcedLoose });
  if (!o.stoppedEarly || o.forcedLoose !== undefined || !SCALE.includes(r.verdict)) return { measurement, result: r };
  const word = r.verdict as ScaleWord;
  // "Tight: clock jitter (P99) 0.4 ms is at most 1 ms." → "clock jitter (P99) 0.4 ms is at most 1 ms"
  const why = r.reason.replace(/^[^:]*:\s*/, '').replace(/\.$/, '');
  return {
    measurement,
    result: { verdict: 'short', reason: `Short: the run was stopped early; it would read ${word} (${why}).`, provisional: word },
  };
}

export function judgement(
  parts: { measurement: string; result: VerdictResult }[],
  stoppedEarly: boolean,
  advice: string[],
): Judgement {
  const worst = worstVerdict(parts.map((p) => p.result));
  const j: Judgement = { verdict: worst.verdict, reason: worst.reason, parts, stoppedEarly };
  if (advice.length) j.advice = advice.join(' ');
  return j;
}

/** The judgement of a run that collected nothing usable. */
export function nothingJudgement(what: string, stoppedEarly: boolean, advice?: string): Judgement {
  const j: Judgement = { verdict: 'short', reason: `Short: ${what}.`, parts: [], stoppedEarly };
  if (advice) j.advice = advice;
  return j;
}

/** "2.4" style: at most one decimal, no trailing zero. */
export const ms1 = (v: number) => `${Number(v.toFixed(1))}`;
