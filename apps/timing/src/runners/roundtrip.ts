/**
 * Round-trip latency (Timing §6.3): Note On pings at random 40–80 ms intervals (so they never line up with USB
 * polling), each with its own note/velocity pair, optionally under a CC stream on the same output.
 */
import { latencySpread } from '@miditools/core';
import { floorFor } from '../analysis';
import { analyzePings, matchPings, type Ping, type ReturnedNote } from '../analysis/roundtrip';
import { seededRandom } from '../sim/random';
import { Scheduler } from '../sim/scheduler';
import type { Length, PingRaw } from '../types';
import type { Runner, RunState } from './api';
import { byLength, decimate, fmtMs, isNoteOn, LEAD_MS, timedRun } from './common';

/** Wait this long after the last ping for late returns. */
const GRACE_MS = 1000;
const NOTHING_BACK_MS = 1000;
/** Pings on channel 1, CC load on channel 16 so the two never mix. */
const PING_STATUS = 0x90;
const CC_STATUS = 0xbf;
const NOTE_OFF_AFTER_MS = 5;
/** CC load is put in the scheduler in chunks, not all at once. */
const CC_CHUNK_MS = 100;

export function pingCount(length: Length): number {
  return byLength(length, 200, 500, 2000);
}

/** Planned length: pings average 60 ms apart. */
export function roundTripDurationMs(length: Length): number {
  return LEAD_MS + pingCount(length) * 60 + GRACE_MS;
}

/** Ping i's note/velocity pair: 60 notes × 127 velocities, unique over 7,620 pings. */
export function pingKey(i: number): { note: number; velocity: number } {
  return { note: 36 + (i % 60), velocity: 1 + (Math.floor(i / 60) % 127) };
}

export const roundTripRunner: Runner = (ctx) =>
  timedRun(ctx, 'round-trip', (control) => {
    const { input, output, clock } = ctx;
    const load = Math.max(0, ctx.settings.loadPerSecond ?? 0);
    const rng = seededRandom(0x7177);
    const pings: Ping[] = [];
    let t = control.t0 + LEAD_MS;
    for (let i = 0; i < pingCount(ctx.settings.length); i++) {
      if (i > 0) t += 40 + 40 * rng.next();
      pings.push({ sent: t, ...pingKey(i) });
    }
    const lastPing = t;
    const returns: ReturnedNote[] = [];
    let received = 0;
    const off = input?.addListener((m) => {
      received++;
      if (isNoteOn(m.data) && (m.data[0]! & 0x0f) === (PING_STATUS & 0x0f)) {
        returns.push({ t: m.timeStamp, note: m.data[1]!, velocity: m.data[2]! });
      }
    });
    const scheduler = output ? new Scheduler({ clock }) : null;
    if (scheduler && output) {
      for (const p of pings) {
        scheduler.send(output, [PING_STATUS, p.note, p.velocity], p.sent);
        scheduler.send(output, [PING_STATUS & 0xef, p.note, 0x40], p.sent + NOTE_OFF_AFTER_MS);
      }
      if (load > 0) {
        const every = 1000 / load;
        let k = 0;
        const chunk = (from: number) => {
          const to = Math.min(from + CC_CHUNK_MS, lastPing);
          for (; control.t0 + LEAD_MS + k * every < to; k++) {
            scheduler.send(output, [CC_STATUS, 1, k % 128], control.t0 + LEAD_MS + k * every);
          }
          if (to < lastPing) scheduler.at(to, () => chunk(to));
        };
        chunk(control.t0 + LEAD_MS);
      }
    }
    const raw = (): PingRaw => {
      const m = matchPings(pings, returns);
      return {
        kind: 'pings',
        pings: pings.map((p, i) => ({ ...p, returned: m.returned[i]! })),
        loadPerSecond: load,
        unmatched: m.unmatched,
      };
    };
    return {
      totalMs: lastPing - control.t0 + GRACE_MS,
      progress(elapsed) {
        const now = clock.now();
        const m = matchPings(pings, returns);
        const points: [number, number][] = [];
        pings.forEach((p, i) => {
          const r = m.returned[i];
          if (r !== null && r !== undefined) points.push([p.sent - control.t0, r - p.sent]);
        });
        const due = pings.filter((p) => p.sent + GRACE_MS < now).length;
        const lost = pings.filter((p, i) => p.sent + GRACE_MS < now && m.returned[i] === null).length;
        const numbers: [string, string][] = [['Pings', `${points.length} of ${pings.length}`]];
        if (points.length) {
          const s = latencySpread(points.map((p) => p[1]));
          numbers.push(['Median', fmtMs(s.median)], ['P99', fmtMs(s.p99)], ['Spread', fmtMs(s.spread)]);
        }
        if (due) numbers.push(['Lost', String(lost)]);
        let state: RunState | undefined;
        if (!input || !output) state = 'nothing-coming-in';
        else if (points.length === 0 && elapsed >= LEAD_MS + NOTHING_BACK_MS) state = received > 0 ? 'wrong-port' : 'loopback-not-connected';
        return { samples: points.length, numbers, chart: { kind: 'histogram', points: decimate(points) }, state };
      },
      cleanup() {
        off?.();
        output?.clear();
        scheduler?.dispose();
      },
      finish(stoppedEarly) {
        const r = raw();
        // Stopped early: pings not yet sent (or not yet due back) are not lost, they never happened.
        if (stoppedEarly) {
          const now = clock.now();
          r.pings = r.pings.filter((p) => p.returned !== null || p.sent + GRACE_MS <= now);
        }
        return { raw: r, ...analyzePings(r, { floorMs: floorFor('round-trip', ctx.floor), stoppedEarly }) };
      },
    };
  });
