/**
 * Drift between devices (Timing §6.4): two devices play a note every beat; Timing listens to both (on two ports, or
 * on two channels of one port). The clock comes from Timing, from device A, or from nowhere (free-run).
 */
import { drift as driftStats, percentile } from '@miditools/core';
import { floorFor } from '../analysis';
import { analyzeDrift, pairBeats } from '../analysis/drift';
import { Scheduler } from '../sim/scheduler';
import type { DriftRaw, Length } from '../types';
import type { Runner, RunState } from './api';
import { byLength, decimate, fmtMs, isNoteOn, LEAD_MS, timedRun } from './common';

const NOTHING_IN_MS = 2000;

export function driftDurationMs(length: Length): number {
  return LEAD_MS + byLength(length, 180_000, 600_000, 1_800_000);
}

export const driftRunner: Runner = (ctx) =>
  timedRun(ctx, 'drift', (control) => {
    const { input, inputB, output, clock } = ctx;
    const mode = ctx.settings.driftClock ?? 'timing';
    const split = ctx.settings.driftSplit ?? (inputB ? 'ports' : 'channels');
    const bpm = ctx.settings.bpm ?? 120;
    const raw: DriftRaw = { kind: 'drift', a: [], b: [], mode };
    const offs: (() => void)[] = [];
    if (split === 'ports') {
      if (input) offs.push(input.addListener((m) => isNoteOn(m.data) && raw.a.push(m.timeStamp)));
      if (inputB) offs.push(inputB.addListener((m) => isNoteOn(m.data) && raw.b.push(m.timeStamp)));
    } else if (input) {
      // One port, two channels: the first channel heard is A, any other is B.
      let channelA: number | null = null;
      offs.push(
        input.addListener((m) => {
          if (!isNoteOn(m.data)) return;
          const ch = m.data[0]! & 0x0f;
          if (channelA === null) channelA = ch;
          (ch === channelA ? raw.a : raw.b).push(m.timeStamp);
        }),
      );
    }
    const scheduler = mode === 'timing' && output ? new Scheduler({ clock }) : null;
    const midiClock = scheduler && output ? scheduler.midiClock(output, { bpm }) : null;
    midiClock?.start(control.t0 + LEAD_MS);
    return {
      totalMs: driftDurationMs(ctx.settings.length),
      progress(elapsed) {
        const a = raw.a;
        const intervals = a.slice(1).map((t, i) => t - a[i]!);
        const beatMs = intervals.length ? percentile(intervals, 50) : 60000 / bpm;
        const p = pairBeats(a, raw.b, beatMs, mode === 'free-run');
        const numbers: [string, string][] = [['Beats', String(p.offsets.length)]];
        let points: [number, number][] = [];
        if (p.offsets.length >= 2) {
          const t0 = p.times[0]!;
          const rel = p.times.map((t) => t - t0);
          const d = driftStats(rel, p.offsets);
          if (mode !== 'free-run') numbers.push(['Mean offset', fmtMs(d.meanOffset)]);
          numbers.push(['Trend', `${d.trendMsPerMinute.toFixed(2)} ms/min`]);
          points = decimate(rel.map((t, i) => [t, p.offsets[i]!]));
        }
        let state: RunState | undefined;
        if (!input || (mode === 'timing' && !output) || (split === 'ports' && !inputB)) state = 'nothing-coming-in';
        else if (raw.a.length + raw.b.length === 0 && elapsed >= LEAD_MS + NOTHING_IN_MS) state = 'nothing-coming-in';
        return { samples: p.offsets.length, numbers, chart: { kind: 'offset', points }, state };
      },
      cleanup() {
        for (const off of offs) off();
        output?.clear();
        midiClock?.stop(clock.now());
        scheduler?.dispose();
      },
      finish(stoppedEarly) {
        const a = analyzeDrift(raw, { bpm, floorMs: floorFor('drift', ctx.floor), stoppedEarly });
        return { raw, ...a };
      },
    };
  });
