/**
 * Clock stability (Timing §6.1) and Timing's own clock through a loopback (§6.5): pulses classified into normal,
 * dropped and extra; phase jitter from a line through pulse number against time (the verdict number), interval
 * jitter alongside, tempo and tempo accuracy from the slope, tempo per 10 s window.
 */
import { clockJitter, jitter, percentile, tempoAccuracy } from '@miditools/core';
import type { ClockRaw, ClockStabilityResult, Judgement } from '../types';
import { judgement, ms1, nothingJudgement, part } from './judge';

export interface PulseClassification {
  /** Times of the pulses kept (normal ones), in order. */
  times: number[];
  /** True pulse number of each kept pulse, counting dropped ones, from 0. */
  pulseNumbers: number[];
  dropped: number;
  extra: number;
  /** Intervals between kept pulses that are neighbours (no dropped pulse between). */
  normalIntervals: number[];
  medianInterval: number;
}

/**
 * Classifies pulses by their gap to the last kept pulse, in units of the typical interval: about 2 (or more) means
 * dropped pulses in between, a short gap whose next gap makes up one interval with it is an extra pulse (the two
 * halves merge back into one interval). Phase jitter up to a quarter of an interval is tolerated.
 */
export function classifyPulses(pulses: readonly number[]): PulseClassification {
  const out: PulseClassification = { times: [], pulseNumbers: [], dropped: 0, extra: 0, normalIntervals: [], medianInterval: 0 };
  if (pulses.length === 0) return out;
  out.times.push(pulses[0]!);
  out.pulseNumbers.push(0);
  if (pulses.length < 2) return out;
  // The interval from spans of two intervals: jitter that alternates early/late cancels in a span, where the
  // median of single intervals could land on the short ones.
  const spans: number[] = [];
  for (let i = 2; i < pulses.length; i++) spans.push((pulses[i]! - pulses[i - 2]!) / 2);
  const m = spans.length ? percentile(spans, 50) : pulses[1]! - pulses[0]!;
  out.medianInterval = m;
  if (!(m > 0)) return out;
  let prev = pulses[0]!;
  let n = 0;
  for (let i = 1; i < pulses.length; i++) {
    const t = pulses[i]!;
    const r = (t - prev) / m;
    if (r < 0.75) {
      const next = pulses[i + 1];
      // Merge when this pulse and the next together span about one interval: this one is the extra.
      if (next === undefined || (next - prev) / m < 1.5) {
        out.extra++;
        continue;
      }
    }
    const k = Math.max(1, Math.round(r));
    out.dropped += k - 1;
    n += k;
    if (k === 1) out.normalIntervals.push(t - prev);
    out.times.push(t);
    out.pulseNumbers.push(n);
    prev = t;
  }
  return out;
}

export interface ClockAnalysisOptions {
  test: 'clock-stability' | 'own-clock';
  /** Nominal tempo: set on the device (clock stability, optional) or sent by Timing (own clock). */
  bpm?: number;
  floorMs: number;
  stoppedEarly: boolean;
}

const TEMPO_WINDOW_MS = 10_000;
/** Fewer pulses than this in a window (a quarter note) give no tempo for it. */
const MIN_WINDOW_PULSES = 24;

function emptyResult(test: ClockAnalysisOptions['test'], c: PulseClassification): ClockStabilityResult {
  return {
    test,
    pulses: c.times.length,
    dropped: c.dropped,
    extra: c.extra,
    intervalJitter: { p50: 0, p99: 0, max: 0, medianInterval: c.medianInterval },
    phaseJitter: { p50: 0, p99: 0, max: 0 },
    bpm: 0,
    tempoWindows: [],
    residuals: [],
    intervals: c.normalIntervals,
  };
}

export function analyzeClock(raw: ClockRaw, o: ClockAnalysisOptions): { result: ClockStabilityResult; judgement: Judgement } {
  const c = classifyPulses(raw.pulses);
  if (c.times.length < 3) {
    return {
      result: emptyResult(o.test, c),
      judgement: nothingJudgement(
        raw.pulses.length ? `only ${raw.pulses.length} clock pulses came in` : 'no clock came in',
        o.stoppedEarly,
        o.test === 'own-clock'
          ? 'Nothing came back: connect a cable from the output to the input (a loopback), or pick the right ports.'
          : 'No clock came in: set the device to send MIDI clock, start its transport, and check the cable and port.',
      ),
    };
  }
  const t0 = c.times[0]!;
  const cj = clockJitter(c.times, c.pulseNumbers);
  const ij =
    c.normalIntervals.length > 0
      ? { ...jitter(c.normalIntervals), medianInterval: percentile(c.normalIntervals, 50) }
      : { p50: 0, p99: 0, max: 0, medianInterval: c.medianInterval };

  const tempoWindows: [number, number][] = [];
  let i = 0;
  while (i < c.times.length) {
    const w = Math.floor((c.times[i]! - t0) / TEMPO_WINDOW_MS);
    let j = i;
    while (j < c.times.length && Math.floor((c.times[j]! - t0) / TEMPO_WINDOW_MS) === w) j++;
    if (j - i >= MIN_WINDOW_PULSES) {
      tempoWindows.push([w * TEMPO_WINDOW_MS, clockJitter(c.times.slice(i, j), c.pulseNumbers.slice(i, j)).bpm]);
    }
    i = j;
  }

  const result: ClockStabilityResult = {
    test: o.test,
    pulses: c.times.length,
    dropped: c.dropped,
    extra: c.extra,
    intervalJitter: { p50: ij.p50, p99: ij.p99, max: ij.max, medianInterval: ij.medianInterval },
    phaseJitter: { p50: cj.p50, p99: cj.p99, max: cj.max },
    bpm: cj.bpm,
    tempoWindows,
    residuals: c.times.map((t, k) => [t - t0, cj.residuals[k]!]),
    intervals: c.normalIntervals,
  };
  if (o.bpm !== undefined && o.bpm > 0) {
    const ta = tempoAccuracy(c.times, o.bpm, c.pulseNumbers);
    result.tempoAccuracy = { ppm: ta.ppm, withinReference: ta.withinReference };
  }

  const faults = c.dropped + c.extra;
  const faultText =
    faults > 0
      ? [c.dropped ? `${c.dropped} dropped pulse${c.dropped > 1 ? 's' : ''}` : '', c.extra ? `${c.extra} extra pulse${c.extra > 1 ? 's' : ''}` : '']
          .filter(Boolean)
          .join(' and ')
      : undefined;
  const common = { samples: c.times.length, floorMs: o.floorMs, stoppedEarly: o.stoppedEarly };
  const parts = [part('clock-jitter', cj.p99, { ...common, forcedLoose: faultText })];
  if (result.tempoAccuracy) parts.push(part('tempo-accuracy', result.tempoAccuracy.ppm, common));

  const advice: string[] = [];
  if (faultText) {
    advice.push(`${faultText[0]!.toUpperCase()}${faultText.slice(1)}: check the cable, and try a direct port instead of a hub.`);
  } else if (parts[0]!.result.verdict === 'loose') {
    advice.push(
      o.test === 'own-clock'
        ? 'This browser sends a wobbly clock: let a hardware device be the master instead.'
        : 'The clock wobbles: try a direct port instead of a hub, or let another device be the master.',
    );
  }
  const ta = parts[1]?.result;
  if (ta?.verdict === 'loose' && result.tempoAccuracy) {
    const pct = Math.abs(result.tempoAccuracy.ppm) / 1e4;
    advice.push(
      `The clock runs ${ms1(pct)}% ${result.tempoAccuracy.ppm > 0 ? 'slow' : 'fast'} (${Number(cj.bpm.toFixed(2))} BPM): check the tempo set on the device.`,
    );
  }
  return { result, judgement: judgement(parts, o.stoppedEarly, advice) };
}
