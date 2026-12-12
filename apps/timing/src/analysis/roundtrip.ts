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

/** A delay growing faster than this means messages queue up: the line carries less than is sent. */
const QUEUE_GROWTH_MS_PER_S = 10;

/** Least-squares slope of the delay over send time, in ms of delay per second; 0 with fewer than 10 returns. */
export function delayGrowth(pings: PingRaw['pings']): number {
  const back = pings.filter((p): p is (typeof p & { returned: number }) => p.returned !== null);
  if (back.length < 10) return 0;
  const xs = back.map((p) => p.sent / 1000);
  const ys = back.map((p) => p.returned - p.sent);
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
  const my = ys.reduce((a, b) => a + b, 0) / ys.length;
  let num = 0;
  let den = 0;
  xs.forEach((x, i) => {
    num += (x - mx) * (ys[i]! - my);
    den += (x - mx) ** 2;
  });
  return den > 0 ? num / den : 0;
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
  const growth = delayGrowth(raw.pings);
  const queueing = growth >= QUEUE_GROWTH_MS_PER_S;
  // Returns that fit no ping, on a quiet line with a steady delay, are the browser's timestamps, not lost messages.
  const badTimestamps = lost > 0 && raw.unmatched >= lost && raw.loadPerSecond === 0 && !queueing;
  // Lost pings are a counted fault, as dropped pulses are for a clock: the run is loose, not short of samples.
  const fault = lost > 0 && !badTimestamps ? `${lost} of ${raw.pings.length} pings were lost` : queueing ? `the delay grows by ${Math.round(growth)} ms per second` : undefined;
  const common = { samples: delays.length, floorMs: o.floorMs, stoppedEarly: o.stoppedEarly };
  const parts = [part('latency-median', s.median, { ...common, forcedLoose: fault }), part('latency-spread', s.spread, common)];
  const j = judgement(parts, o.stoppedEarly, []);
  const advice: string[] = [];
  if (queueing) {
    advice.push(
      `Messages queue up: the delay grows by ${Math.round(growth)} ms per second${lost > 0 ? ` and ${lost} of ${raw.pings.length} pings came back too late or not at all` : ''}. ` +
        (raw.loadPerSecond > 0
          ? `At ${raw.loadPerSecond} CC messages per second DIN is congested (about 1 ms per message); thin out CC streams or spread them over more ports.`
          : 'Something on the way carries less than is sent: try a direct port instead of a hub.'),
    );
  } else if (badTimestamps) {
    advice.push(
      `${lost} of ${raw.pings.length} pings came back with times that cannot be theirs: this browser's MIDI timestamps are unreliable, so those are left out. ` +
        'The cable is fine; measure in Chrome or Edge for exact figures.',
    );
  } else if (raw.loadPerSecond > 0 && (j.verdict === 'loose' || lost > 0)) {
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
