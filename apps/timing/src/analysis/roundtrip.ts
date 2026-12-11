/**
 * Round-trip latency (Timing §6.3): pings matched to their returns by note and velocity, delays from the scheduled
 * send time, lost pings counted and kept out of the latency figures (Timing §9).
 */
import { latencySpread } from '@miditools/core';
import type { Judgement, PingRaw, RoundTripResult } from '../types';
import { judgement, ms1, nothingJudgement, part } from './judge';

export interface Ping {
  sent: number;
  note: number;
  velocity: number;
}

export interface ReturnedNote {
  t: number;
  note: number;
  velocity: number;
}

/** A return later than this after its ping is not that ping's (it is lost, and the return unmatched). */
export const MATCH_WINDOW_MS = 1000;

/**
 * Matches every returned Note On to the earliest unanswered ping with the same note and velocity sent before it,
 * within MATCH_WINDOW_MS. Pings use distinct note/velocity pairs, so within a window the match is unique.
 */
export function matchPings(pings: readonly Ping[], returns: readonly ReturnedNote[]): { returned: (number | null)[]; unmatched: number } {
  const returned: (number | null)[] = pings.map(() => null);
  const byKey = new Map<number, number[]>();
  pings.forEach((p, i) => {
    const key = p.note * 128 + p.velocity;
    const list = byKey.get(key);
    if (list) list.push(i);
    else byKey.set(key, [i]);
  });
  for (const list of byKey.values()) list.sort((a, b) => pings[a]!.sent - pings[b]!.sent);
  let unmatched = 0;
  const sorted = [...returns].sort((a, b) => a.t - b.t);
  for (const r of sorted) {
    const list = byKey.get(r.note * 128 + r.velocity);
    const i = list?.find((k) => returned[k] === null && pings[k]!.sent <= r.t && r.t - pings[k]!.sent <= MATCH_WINDOW_MS);
    if (i === undefined) unmatched++;
    else returned[i] = r.t;
  }
  return { returned, unmatched };
}

export interface RoundTripOptions {
  floorMs: number;
  stoppedEarly: boolean;
}

export function analyzePings(raw: PingRaw, o: RoundTripOptions): { result: RoundTripResult; judgement: Judgement } {
  const delays = raw.pings.filter((p) => p.returned !== null).map((p) => p.returned! - p.sent);
  const lost = raw.pings.length - delays.length;
  const base = { test: 'round-trip' as const, sent: raw.pings.length, lost, unmatched: raw.unmatched, loadPerSecond: raw.loadPerSecond };
  if (delays.length === 0) {
    return {
      result: { ...base, median: 0, p99: 0, min: 0, max: 0, spread: 0, delays },
      judgement: nothingJudgement(
        'no ping came back',
        o.stoppedEarly,
        raw.unmatched > 0
          ? 'Messages came back, but not the pings: pick the input the loopback cable goes into.'
          : 'Nothing came back: connect a cable from the output to the input (a loopback), or turn on MIDI thru on the device in between.',
      ),
    };
  }
  const s = latencySpread(delays);
  const result: RoundTripResult = { ...base, median: s.median, p99: s.p99, min: s.min, max: s.max, spread: s.spread, delays };
  const common = { samples: delays.length, floorMs: o.floorMs, stoppedEarly: o.stoppedEarly };
  const parts = [part('latency-median', s.median, common), part('latency-spread', s.spread, common)];
  const j = judgement(parts, o.stoppedEarly, []);
  const advice: string[] = [];
  if (raw.loadPerSecond > 0 && (j.verdict === 'loose' || lost > 0)) {
    advice.push(
      `At ${raw.loadPerSecond} CC messages per second the round trip ${lost > 0 ? `loses ${lost} of ${raw.pings.length} messages` : 'gets loose'}: ` +
        'DIN is congested (about 1 ms per message); thin out CC streams or spread them over more ports.',
    );
  } else if (lost > 0) {
    advice.push(`${lost} of ${raw.pings.length} pings were lost: check the cable and connections, and try a direct port instead of a hub.`);
  } else if (j.verdict === 'loose') {
    advice.push(`Slowest messages take ${ms1(s.p99)} ms: try a direct port instead of a hub, or another interface.`);
  }
  if (advice.length) j.advice = advice.join(' ');
  return { result, judgement: j };
}
