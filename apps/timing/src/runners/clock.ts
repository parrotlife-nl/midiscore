/**
 * Clock stability (Timing §6.1): listen to a device's clock. Timing's own clock (§6.5): send a clock and listen to
 * it coming back through a loopback. Both end in the same clock analysis.
 */
import { clockJitter, jitter } from '@miditools/core';
import { analyzeClock, classifyPulses } from '../analysis/clock';
import { floorFor } from '../analysis';
import { Scheduler } from '../sim/scheduler';
import type { ClockRaw, Length } from '../types';
import type { Progress, RunContext, Runner, RunState } from './api';
import { byLength, decimate, fmtMs, LEAD_MS, timedRun } from './common';

/** No pulse this long after the start: show 'no-clock' (or 'loopback-not-connected' for own clock). */
const NO_CLOCK_MS = 2000;
const NOTHING_BACK_MS = 1000;
/** Live figures use the latest pulses only, so a long run's progress stays cheap. */
const LIVE_PULSES = 2400;

export function clockDurationMs(length: Length): number {
  return byLength(length, 60_000, 120_000, 600_000);
}

function collect(raw: ClockRaw, data: Uint8Array, t: number) {
  switch (data[0]) {
    case 0xf8:
      raw.pulses.push(t);
      break;
    case 0xfa:
      raw.transport.push({ t, type: 'start' });
      break;
    case 0xfb:
      raw.transport.push({ t, type: 'continue' });
      break;
    case 0xfc:
      raw.transport.push({ t, type: 'stop' });
      break;
  }
}

function liveProgress(raw: ClockRaw, state: RunState | undefined, startT: number): Omit<Progress, 'elapsedMs' | 'totalMs'> {
  const numbers: [string, string][] = [['Pulses', String(raw.pulses.length)]];
  let points: [number, number][] = [];
  const recent = raw.pulses.slice(-LIVE_PULSES);
  const c = classifyPulses(recent);
  if (c.times.length >= 3) {
    const cj = clockJitter(c.times, c.pulseNumbers);
    numbers.push(['Phase jitter P99', fmtMs(cj.p99)]);
    if (c.normalIntervals.length) numbers.push(['Interval jitter P99', fmtMs(jitter(c.normalIntervals).p99)]);
    numbers.push(['Tempo', `${cj.bpm.toFixed(2)} BPM`]);
    points = decimate(c.times.map((t, i) => [t - startT, cj.residuals[i]!]));
  }
  const faults = classifyPulses(raw.pulses);
  if (faults.dropped || faults.extra) numbers.push(['Dropped / extra', `${faults.dropped} / ${faults.extra}`]);
  return { samples: raw.pulses.length, numbers, chart: { kind: 'offset', points }, state };
}

export const clockStabilityRunner: Runner = (ctx) =>
  timedRun(ctx, 'clock-stability', (control) => {
    const raw: ClockRaw = { kind: 'clock', pulses: [], transport: [] };
    const off = ctx.input?.addListener((m) => collect(raw, m.data, m.timeStamp));
    return {
      totalMs: clockDurationMs(ctx.settings.length),
      progress(elapsed) {
        const state: RunState | undefined = !ctx.input
          ? 'nothing-coming-in'
          : raw.pulses.length === 0 && elapsed >= NO_CLOCK_MS
            ? 'no-clock'
            : undefined;
        return liveProgress(raw, state, control.t0);
      },
      cleanup() {
        off?.();
      },
      finish(stoppedEarly) {
        const a = analyzeClock(raw, {
          test: 'clock-stability',
          bpm: ctx.settings.bpm,
          floorMs: floorFor('clock-stability', ctx.floor),
          stoppedEarly,
        });
        return { raw, ...a };
      },
    };
  });

/**
 * Timing's clock out through a loopback and back in, for `durationMs`. Used by the own-clock runner and by the
 * self-test. Returns the raw pulses as they came back.
 */
export function ownClockSession(ctx: RunContext, startAt: number) {
  const raw: ClockRaw = { kind: 'clock', pulses: [], transport: [] };
  const off = ctx.input?.addListener((m) => collect(raw, m.data, m.timeStamp));
  const scheduler = ctx.output ? new Scheduler({ clock: ctx.clock }) : null;
  const midiClock = scheduler && ctx.output ? scheduler.midiClock(ctx.output, { bpm: ctx.settings.bpm ?? 120 }) : null;
  midiClock?.start(startAt);
  return {
    raw,
    stop() {
      off?.();
      ctx.output?.clear();
      midiClock?.stop(ctx.clock.now());
      scheduler?.dispose();
    },
  };
}

export const ownClockRunner: Runner = (ctx) =>
  timedRun(ctx, 'own-clock', (control) => {
    const startAt = control.t0 + LEAD_MS;
    const session = ownClockSession(ctx, startAt);
    return {
      totalMs: LEAD_MS + clockDurationMs(ctx.settings.length),
      progress(elapsed) {
        const state: RunState | undefined =
          !ctx.input || !ctx.output
            ? 'nothing-coming-in'
            : session.raw.pulses.length === 0 && elapsed >= LEAD_MS + NOTHING_BACK_MS
              ? 'loopback-not-connected'
              : undefined;
        return liveProgress(session.raw, state, control.t0);
      },
      cleanup() {
        session.stop();
      },
      finish(stoppedEarly) {
        const a = analyzeClock(session.raw, {
          test: 'own-clock',
          bpm: ctx.settings.bpm ?? 120,
          floorMs: floorFor('own-clock', ctx.floor),
          stoppedEarly,
        });
        return { raw: session.raw, ...a };
      },
    };
  });
