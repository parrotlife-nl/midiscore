/**
 * Drift between devices (Timing §6.4): A and B paired per beat, the offset of B against A, its mean and its trend.
 * Free-running devices were never synced, so their mean offset is arbitrary: only the trend (their tempo mismatch)
 * is judged, and told in musician language.
 */
import { drift, percentile } from '@miditools/core';
import type { DriftRaw, DriftResult, Judgement } from '../types';
import { nearestIndex } from './follow';
import { judgement, ms1, nothingJudgement, part } from './judge';

/**
 * Pairs every A note with the nearest B note within half a beat. In free-run B slides against A, so each B is looked
 * for near where the previous offset predicts it: the offsets keep counting past half a beat instead of jumping to
 * the next beat.
 */
export function pairBeats(a: readonly number[], b: readonly number[], beatMs: number, track: boolean): { times: number[]; offsets: number[] } {
  const as = [...a].sort((x, y) => x - y);
  const bs = [...b].sort((x, y) => x - y);
  const times: number[] = [];
  const offsets: number[] = [];
  if (!as.length || !bs.length) return { times, offsets };
  let prev: number | null = null;
  for (const t of as) {
    const target: number = track && prev !== null ? t + prev : t;
    const nb: number = bs[nearestIndex(bs, target)]!;
    if (Math.abs(nb - target) > beatMs / 2) continue;
    prev = nb - t;
    times.push(t);
    offsets.push(prev);
  }
  return { times, offsets };
}

/** "a 16th apart after 42 minutes": how long until the drift adds up to one 16th at `bpm`. */
export function musicianLine(trendMsPerMinute: number, bpm: number): string | undefined {
  const rate = Math.abs(trendMsPerMinute);
  if (!(rate >= 0.1)) return undefined;
  const minutes = 15000 / bpm / rate;
  if (minutes < 1) return `a 16th apart after ${Math.max(1, Math.round(minutes * 60))} seconds`;
  if (minutes < 120) return `a 16th apart after ${Math.round(minutes)} minute${Math.round(minutes) === 1 ? '' : 's'}`;
  return `a 16th apart after ${ms1(minutes / 60)} hours`;
}

export interface DriftOptions {
  /** Test tempo; also the beat length when A has too few notes to measure it. */
  bpm: number;
  floorMs: number;
  stoppedEarly: boolean;
}

export function analyzeDrift(raw: DriftRaw, o: DriftOptions): { result: DriftResult; judgement: Judgement } {
  const a = [...raw.a].sort((x, y) => x - y);
  const intervals: number[] = [];
  for (let i = 1; i < a.length; i++) intervals.push(a[i]! - a[i - 1]!);
  const beatMs = intervals.length ? percentile(intervals, 50) : 60000 / o.bpm;
  const { times, offsets } = pairBeats(a, raw.b, beatMs, raw.mode === 'free-run');
  if (offsets.length < 2) {
    return {
      result: { test: 'drift', beats: offsets.length, meanOffset: offsets[0] ?? 0, trendMsPerMinute: 0, sd: 0, offsets: [] },
      judgement: nothingJudgement(
        !raw.a.length && !raw.b.length ? 'no notes came in' : `notes came in from ${raw.a.length ? 'A' : 'B'} only`,
        o.stoppedEarly,
        'Both devices must play a note every beat to MIDI out: check their patterns, cables and the ports or channels.',
      ),
    };
  }
  const t0 = times[0]!;
  const rel = times.map((t) => t - t0);
  const d = drift(rel, offsets);
  const result: DriftResult = {
    test: 'drift',
    beats: d.n,
    meanOffset: d.meanOffset,
    trendMsPerMinute: d.trendMsPerMinute,
    sd: d.sd,
    offsets: rel.map((t, i) => [t, offsets[i]!]),
  };
  const common = { samples: d.n, floorMs: o.floorMs, stoppedEarly: o.stoppedEarly };
  const parts =
    raw.mode === 'free-run'
      ? [part('drift-trend', d.trendMsPerMinute, common)]
      : [part('drift-offset', d.meanOffset, common), part('drift-trend', d.trendMsPerMinute, common)];
  if (raw.mode === 'free-run') {
    const line = musicianLine(d.trendMsPerMinute, o.bpm);
    if (line) result.musicianLine = line;
  }
  const advice: string[] = [];
  const trendWord = parts[parts.length - 1]!.result.verdict;
  if (raw.mode === 'free-run') {
    if (trendWord === 'acceptable' || trendWord === 'loose') {
      advice.push(`Free-running, they drift ${result.musicianLine ? `(${result.musicianLine})` : 'apart'}: sync both to one clock.`);
    }
  } else {
    if (trendWord === 'loose') advice.push('B drifts against A on the same clock: check that both follow the clock, not their own tempo.');
    const lag = Math.round(d.meanOffset);
    if (parts[0]!.result.verdict !== 'tight' && Math.abs(lag) >= 2) {
      advice.push(`B plays ${Math.abs(lag)} ms ${lag > 0 ? 'behind' : 'ahead of'} A: delay ${lag > 0 ? 'A' : 'B'}'s track by ${Math.abs(lag)} ms.`);
    }
  }
  return { result, judgement: judgement(parts, o.stoppedEarly, advice) };
}
