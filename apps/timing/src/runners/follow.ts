/**
 * Clock follow (Timing §6.2): Timing sends a steady clock with Start; the device follows and plays a note every 16th
 * (or beat). Optionally the tempo steps up 5 BPM halfway (120 → 125 by default).
 */
import { followSpread } from '@miditools/core';
import { floorFor } from '../analysis';
import { analyzeFollow, expectedPositions } from '../analysis/follow';
import { nearestIndex } from '../analysis/follow';
import type { FollowRaw, Length } from '../types';
import type { Runner, RunState } from './api';
import { byLength, decimate, endClock, fmtMs, isNoteOn, LEAD_MS, timedRun } from './common';

const NOTHING_IN_MS = 2000;
const TEMPO_STEP_BPM = 5;

export function followDurationMs(length: Length): number {
  return LEAD_MS + byLength(length, 60_000, 120_000, 600_000);
}

export const clockFollowRunner: Runner = (ctx) =>
  timedRun(ctx, 'clock-follow', (control) => {
    const { input, output, clock } = ctx;
    const bpm = ctx.settings.bpm ?? 120;
    const totalMs = followDurationMs(ctx.settings.length);
    const startSent = control.t0 + LEAD_MS;
    const notes: number[] = [];
    const off = input?.addListener((m) => {
      if (isNoteOn(m.data)) notes.push(m.timeStamp);
    });
    const scheduler = output ? ctx.scheduler : null;
    const midiClock = scheduler && output ? scheduler.midiClock(output, { bpm }) : null;
    // The reference: every pulse's scheduled time, as handed to the port.
    const pulses: number[] = [];
    // The scheduler lives as long as the page: the listener must go with the run, or it collects later runs' pulses.
    const offSent = scheduler?.onSent((e) => {
      if (e.data?.[0] === 0xf8) pulses.push(e.t);
    });
    midiClock?.start(startSent);
    let tempoStepAt: number | undefined;
    if (ctx.settings.tempoStep && midiClock) {
      tempoStepAt = startSent + (totalMs - LEAD_MS) / 2;
      midiClock.setTempo(bpm + TEMPO_STEP_BPM, tempoStepAt);
    }
    const noteEvery = ctx.settings.noteEvery ?? '16th';
    let endedAt = Infinity;
    const raw = (): FollowRaw => {
      const r: FollowRaw = {
        kind: 'follow',
        // Pulses handed to the port after the run ended were cleared from it, never sent.
        clockSent: pulses.filter((t) => t <= endedAt),
        startSent,
        notes: [...notes],
        noteEvery,
      };
      if (tempoStepAt !== undefined) r.tempoStepAt = tempoStepAt;
      return r;
    };
    return {
      totalMs,
      progress(elapsed) {
        const r = raw();
        const expected = expectedPositions(r);
        const points: [number, number][] = expected.length
          ? notes.map((t) => [t - startSent, t - expected[nearestIndex(expected, t)]!])
          : [];
        const numbers: [string, string][] = [['Notes', String(notes.length)]];
        if (points.length) {
          const s = followSpread(points.map((p) => p[1]));
          numbers.push(['Offset', fmtMs(s.offset)], ['Spread', fmtMs(s.spread)]);
        }
        let state: RunState | undefined;
        if (!input || !output) state = 'nothing-coming-in';
        else if (notes.length === 0 && elapsed >= LEAD_MS + NOTHING_IN_MS) state = 'nothing-coming-in';
        return { samples: notes.length, numbers, chart: { kind: 'offset', points: decimate(points) }, state };
      },
      cleanup() {
        endedAt = clock.now();
        off?.();
        endClock(scheduler, midiClock, endedAt);
        offSent?.();
      },
      finish(stoppedEarly) {
        const r = raw();
        const a = analyzeFollow(r, { floorMs: floorFor('clock-follow', ctx.floor), stoppedEarly, deviceName: input?.name });
        return { raw: r, ...a };
      },
    };
  });
