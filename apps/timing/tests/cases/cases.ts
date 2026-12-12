/**
 * The simulated cases of Timing §17: each builds seeded simulated devices on a VirtualClock and runs the real runner
 * against them, the live path without hardware. Expected numbers, verdicts and tolerances are in
 * `<case>.expected.json` next to this file.
 */
import type { RunOutcome } from '../../src/runners/api';
import { RUNNERS } from '../../src/runners';
import {
  createClockSource,
  createFollower,
  createFreeRunner,
  createLoopback,
  DIN_BYTE_MS,
  VirtualClock,
  type ClockSourceOptions,
  type LoopbackOptions,
} from '@miditools/core';
import type { SetupFloor } from '@miditools/core';
import type { ClockStabilityResult, RoundTripResult, SelfTestResult } from '../../src/types';
import { FINE_FLOOR, runVirtual } from '../helpers';

export interface SimCase {
  name: string;
  run(): Promise<RunOutcome>;
  /** Extra fields computed from the outcome, next to the paths into result and judgement. */
  derived?(o: RunOutcome): Record<string, unknown>;
  /** Simulated (virtual) duration; documentation only. */
}

/** The device is already running when the run begins listening: Start 50 ms in. */
const CLOCK_START_MS = 50;

async function clockCase(source: Omit<ClockSourceOptions, 'clock'>, bpmSetting?: number): Promise<RunOutcome> {
  const clock = new VirtualClock();
  const input = createClockSource({ ...source, clock });
  input.start(CLOCK_START_MS);
  const { outcome } = await runVirtual(clock, RUNNERS['clock-stability'], {
    settings: { length: 'default', bpm: bpmSetting },
    input,
    floor: FINE_FLOOR,
  });
  return outcome;
}

async function roundTripCase(loop: Omit<LoopbackOptions, 'clock'>, loadPerSecond = 0, floor: SetupFloor = FINE_FLOOR): Promise<RunOutcome> {
  const clock = new VirtualClock();
  const l = createLoopback({ ...loop, clock });
  const { outcome } = await runVirtual(clock, RUNNERS['round-trip'], {
    settings: { length: 'default', loadPerSecond },
    input: l.input,
    output: l.output,
    floor,
  });
  return outcome;
}

const normal = (mean: number, sd: number) => ({ kind: 'normal' as const, mean, sd });
/** Normal sd whose P99 of the absolute value is `p99`: |N(0, sd)| has its P99 at 2.576 sd. */
const sdForP99 = (p99: number) => p99 / 2.5758;

export const CASES: SimCase[] = [
  { name: 'perfect-clock', run: () => clockCase({ bpm: 120 }, 120) },
  { name: 'clock-jitter-0.5ms', run: () => clockCase({ bpm: 120, jitter: normal(0, sdForP99(0.5)), seed: 11 }, 120) },
  { name: 'clock-jitter-4ms', run: () => clockCase({ bpm: 120, jitter: normal(0, sdForP99(4)), seed: 12 }, 120) },
  { name: 'clock-slow-0.2pct', run: () => clockCase({ bpm: 120, tempoErrorPpm: 2000, jitter: normal(0, 0.1), seed: 13 }, 120) },
  { name: 'clock-two-dropped', run: () => clockCase({ bpm: 120, jitter: normal(0, 0.1), drop: { pulses: [1000, 3000] }, seed: 14 }, 120) },
  {
    name: 'clock-warm-up-drift',
    run: () => clockCase({ bpm: 120, driftPpmPerMinute: 30, jitter: normal(0, 0.1), seed: 15 }, 120),
    derived(o) {
      const w = (o.result as ClockStabilityResult).tempoWindows;
      return { tempoWindowDeltaBpm: w[w.length - 1]![1] - w[0]![1], tempoWindowCount: w.length };
    },
  },
  { name: 'loopback-2ms', run: () => roundTripCase({ delay: normal(2, 0.3), seed: 21 }) },
  {
    name: 'loopback-7ms-heavy-tail',
    run: () =>
      roundTripCase({
        delay: {
          kind: 'mixture',
          parts: [
            { weight: 0.95, dist: normal(7, 0.3) },
            // A long right tail, as a busy USB bus or driver gives: lognormal around 10 ms, rare stragglers far out.
            { weight: 0.05, dist: { kind: 'lognormal', mu: Math.log(10), sigma: 0.45 } },
          ],
        },
        seed: 22,
      }),
    derived: (o) => {
      const r = o.result as RoundTripResult;
      return { tailBeyondP99Ms: r.max - r.p99 };
    },
  },
  {
    name: 'loopback-loses-under-load',
    // A DIN cable at 1,000 CC/s into an interface with a small buffer: a message sent while more than 2.5 bytes
    // still wait on the wire is lost.
    run: () => roundTripCase({ delay: normal(2, 0.3), byteMs: DIN_BYTE_MS, queueLimitBytes: 2.5, seed: 23 }, 1000),
    derived: (o) => ({ adviceMentionsCongestion: /congested/.test(o.judgement?.advice ?? '') }),
  },
  {
    name: 'follower-6ms-late',
    async run() {
      const clock = new VirtualClock();
      // "1 ms spread" is the verdict statistic, P99 − P1 = 4.65 sd for a normal spread.
      const f = createFollower({ clock, name: 'TR-8S', offset: normal(6, 1 / 4.6527), seed: 31 });
      const { outcome } = await runVirtual(clock, RUNNERS['clock-follow'], {
        settings: { length: 'default', bpm: 120, noteEvery: '16th' },
        input: f.input,
        output: f.output,
        floor: FINE_FLOOR,
      });
      return outcome;
    },
    derived: (o) => ({ adviceMentionsDelay: /The device plays 6 ms late when slaved: delay its track by −6 ms/.test(o.judgement?.advice ?? '') }),
  },
  {
    name: 'drift-3ms-per-minute',
    async run() {
      const clock = new VirtualClock();
      // 50 ppm at 120 BPM: 0.025 ms per 500 ms beat, 3 ms per minute. Never synced: B starts 37 ms after A.
      const a = createFreeRunner({ clock, bpm: 120, jitter: normal(0, 0.2), startAt: 100, seed: 41 });
      const b = createFreeRunner({ clock, bpm: 120, jitter: normal(0, 0.2), tempoErrorPpm: 50, startAt: 137, seed: 42 });
      const { outcome } = await runVirtual(
        clock,
        RUNNERS.drift,
        {
          settings: { length: 'default', bpm: 120, driftClock: 'free-run', driftSplit: 'ports' },
          input: a,
          inputB: b,
          floor: FINE_FLOOR,
        },
        { stepMs: 2000 },
      );
      return outcome;
    },
  },
  {
    name: 'coarse-1ms-floor',
    async run() {
      // The self-test sets the floor from the loopback's coarse stamps; the round trip is then judged with it.
      const clock = new VirtualClock();
      const l = createLoopback({ clock, delay: normal(2, 0.3), timestampGridMs: 1, seed: 51 });
      const input = l.input;
      const self = await runVirtual(clock, RUNNERS['self-test'], { settings: { length: 'default' }, input, output: l.output, floor: FINE_FLOOR });
      const floor = { inputMs: (self.outcome.result as SelfTestResult).input.floorMs };
      const { outcome } = await runVirtual(clock, RUNNERS['round-trip'], { settings: { length: 'default' }, input, output: l.output, floor });
      return outcome;
    },
  },
];
