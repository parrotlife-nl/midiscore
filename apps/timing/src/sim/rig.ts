/**
 * The simulated ports Timing offers next to hardware (Core spec §4.1, Timing §17): one of each device a test needs,
 * so every test runs without gear. Built from core's simulated devices, all seeded and all on the clock given, so the
 * UI can run them faster than real time with an AcceleratedClock (the runner must then use the same clock). The app
 * adds the ports to its MidiHub, which lists them after the hardware ports.
 */
import {
  createFollower,
  createLoopback,
  DIN_BYTE_MS,
  SimulatedClockSource,
  type Follower,
  type MidiInputPort,
  type MidiMessageListener,
  type MidiOutputPort,
  type MidiPortInfo,
  type TimerClock,
} from '@miditools/core';
import type { TestSettings } from '../types';
import { createDriftPair, type DriftMode } from './driftpair';

export interface SimulatedRigOptions {
  /** Tempo of the simulated master clock and of free-running devices. Default 120. */
  bpm?: number;
  seed?: number;
}

export interface SimulatedRig {
  inputs: MidiInputPort[];
  outputs: MidiOutputPort[];
  /**
   * Set the simulated devices up for a run, as a user would set up real ones: the follower plays every 16th or
   * every beat (settings.noteEvery), the drift pair runs on the clock chosen in settings.driftClock.
   */
  configure(settings: TestSettings): void;
}

/** Port names, as shown in the port pickers. */
export const SIMULATED_PORT_NAMES = {
  clock: 'Simulated clock (master)',
  loopback: 'Simulated loopback',
  follower: 'Simulated follower',
  driftA: 'Simulated drift pair A',
  driftB: 'Simulated drift pair B',
  driftMerged: 'Simulated drift pair A+B (merged)',
  driftClockIn: 'Simulated drift pair (clock in)',
  coarse: 'Simulated coarse loopback (1 ms)',
} as const;

/**
 * A master that is simply running: Start 50 ms after the first listener arrives, quiet once the last one leaves.
 * Local because core's clock source only starts on start(), which a runner (written for hardware) never calls.
 */
export class RunningClockSource extends SimulatedClockSource {
  protected active() {
    this.start(this.clock.now() + 50);
  }
}

/**
 * Core's follower plays a fixed grid; the rig's follower changes grid between runs (16ths or beats). These stable
 * ports stand in front of a core follower that setPulsesPerNote() replaces. Sends pass their timestamp straight
 * through, so the device still receives every message at its scheduled time.
 */
function switchableFollower(make: (pulsesPerNote: number) => Follower, id: string, name: string) {
  let pulsesPerNote = 6;
  let device = make(pulsesPerNote);
  const listeners = new Set<MidiMessageListener>();
  const relay: MidiMessageListener = (m) => {
    for (const fn of [...listeners]) fn(m);
  };
  let unhook: (() => void) | null = null;
  const info = { kind: 'simulated', manufacturer: 'Miditools', state: 'connected', name } as const;
  const input: MidiInputPort = {
    ...info,
    id: `${id}-in`,
    direction: 'input',
    addListener(fn) {
      listeners.add(fn);
      unhook ??= device.input.addListener(relay);
      return () => {
        if (listeners.delete(fn) && !listeners.size) {
          unhook?.();
          unhook = null;
        }
      };
    },
  };
  const output: MidiOutputPort = {
    ...info,
    id: `${id}-out`,
    direction: 'output',
    send: (data, timestamp) => device.output.send(data, timestamp),
    clear: () => device.output.clear(),
  };
  return {
    input,
    output,
    setPulsesPerNote(p: number) {
      if (p === pulsesPerNote) return;
      pulsesPerNote = p;
      device.output.clear();
      const listening = !!unhook;
      unhook?.();
      device = make(p);
      unhook = listening ? device.input.addListener(relay) : null;
    },
  };
}

export function createSimulatedRig(clock: TimerClock, options: SimulatedRigOptions = {}): SimulatedRig {
  const bpm = options.bpm ?? 120;
  const seed = options.seed ?? 1;
  // A decent master: 30 ppm slow, 0.15 ms phase jitter.
  const master = new RunningClockSource({
    clock,
    id: 'sim-clock',
    name: SIMULATED_PORT_NAMES.clock,
    bpm,
    seed,
    tempoErrorPpm: 30,
    jitter: { kind: 'normal', mean: 0, sd: 0.15 },
  });
  // A DIN loopback through a USB interface: about 2 ms ± 0.3 ms plus wire time; a small buffer that overflows under load.
  const loopback = createLoopback({
    clock,
    id: 'sim-loopback',
    name: SIMULATED_PORT_NAMES.loopback,
    delay: { kind: 'normal', mean: 2, sd: 0.3 },
    byteMs: DIN_BYTE_MS,
    queueLimitBytes: 24,
    seed: seed + 1,
  });
  // A drum machine slaved to clock: 6 ms late, tight, its first note no earlier than 8 ms after Start, two beats to
  // settle after a tempo change.
  const follower = switchableFollower(
    (pulsesPerNote) =>
      createFollower({
        clock,
        id: 'sim-follower-device',
        name: SIMULATED_PORT_NAMES.follower,
        offset: { kind: 'normal', mean: 6, sd: 0.3 },
        pulsesPerNote,
        startResponseMs: 8,
        tempoLagBeats: 2,
        seed: seed + 2,
      }),
    'sim-follower',
    SIMULATED_PORT_NAMES.follower,
  );
  // Two devices: 1 ms and 2.5 ms late on a shared clock; free-running, B is 50 ppm slow (3 ms per minute at any tempo).
  const drift = createDriftPair({
    clock,
    id: 'sim-drift',
    name: 'Simulated drift pair',
    bpm,
    a: { offset: { kind: 'normal', mean: 1, sd: 0.2 } },
    b: { offset: { kind: 'normal', mean: 2.5, sd: 0.3 }, tempoErrorPpm: 50 },
    seed: seed + 3,
  });
  // The same loopback as above, seen through a stack that stamps input on a 1 ms grid.
  const coarse = createLoopback({
    clock,
    id: 'sim-coarse',
    name: SIMULATED_PORT_NAMES.coarse,
    delay: { kind: 'normal', mean: 2, sd: 0.3 },
    byteMs: DIN_BYTE_MS,
    timestampGridMs: 1,
    seed: seed + 4,
  });

  return {
    inputs: [master, loopback.input, follower.input, drift.inputA, drift.inputB, drift.merged, coarse.input],
    outputs: [loopback.output, follower.output, drift.output, coarse.output],
    configure(settings) {
      follower.setPulsesPerNote(settings.noteEvery === 'beat' ? 24 : 6);
      drift.mode = (settings.driftClock ?? 'timing') satisfies DriftMode;
      drift.bpm = settings.bpm ?? bpm;
    },
  };
}

/** True for the ports of the simulated rig (and any other simulated port). */
export function isSimulated(port: MidiPortInfo): boolean {
  return port.kind === 'simulated';
}
