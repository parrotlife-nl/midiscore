/**
 * A simulated device that follows clock (Timing §6.2): it receives clock on its output side and, while running,
 * plays a note every `pulsesPerNote` pulses, offset from the pulse by a draw from a distribution. Like a real
 * sequencer it can need time after Start (`startResponseMs`) and place the notes inside a beat with a tempo
 * estimate that trails tempo changes (`tempoLagBeats`).
 */
import { simulatedId, SimulatedInput, SimulatedOutput, type SimulatedPortOptions } from './port';
import { sampler, seededRandom, type Distribution } from './random';

const PPQ = 24;

export interface FollowerOptions extends SimulatedPortOptions {
  /** Offset of each note from its pulse, ms. Default 0. */
  offset?: Distribution;
  /** Pulses per note: 6 = sixteenths, 24 = quarters. Default 6. */
  pulsesPerNote?: number;
  /**
   * The first note after Start comes no earlier than this many ms after Start; notes due before then (other than
   * that first one) are not played, the device was not ready. Default: no such limit.
   */
  startResponseMs?: number;
  /**
   * Notes inside a beat are placed from the beat's first pulse with the device's tempo estimate, which is the
   * length of the beat that ended this many beats before the current one began: after a tempo change the old tempo
   * is kept for this many beats. Notes on a beat's first pulse are never affected. Default 0: every note on its pulse.
   */
  tempoLagBeats?: number;
  /** Default channel 10 (index 9), note 37, velocity 100, gate 20 ms. */
  channel?: number;
  note?: number;
  velocity?: number;
  gateMs?: number;
  seed?: number;
}

export interface Follower {
  /** The tool sends clock and Start/Stop/Continue here. */
  output: SimulatedOutput;
  /** The follower's notes arrive here. */
  input: SimulatedInput;
  /** Change the grid, as a user does on the device between runs; it applies from the next pulse. */
  setPulsesPerNote(pulsesPerNote: number): void;
}

function checkPulses(n: number) {
  if (!Number.isInteger(n) || n < 1) throw new RangeError(`follower: pulsesPerNote must be a whole number >= 1 (got ${n})`);
  return n;
}

export function createFollower(options: FollowerOptions = {}): Follower {
  const name = options.name ?? 'Follower (simulated)';
  const base = options.id ?? simulatedId('follower');
  const drawOffset = sampler(options.offset ?? 0, seededRandom(options.seed ?? 1));
  let every = checkPulses(options.pulsesPerNote ?? 6);
  const lag = options.tempoLagBeats ?? 0;
  const ch = (options.channel ?? 9) & 15;
  const note = options.note ?? 37;
  const vel = options.velocity ?? 100;
  const gate = options.gateMs ?? 20;
  if (!(lag >= 0) || !Number.isInteger(lag)) throw new RangeError(`follower: tempoLagBeats must be a whole number >= 0 (got ${lag})`);
  const input = new SimulatedInput({ ...options, id: `${base}-in`, name });
  let running = false;
  let pulse = 0;
  let last = -Infinity;
  /** Times of the beats' first pulses since Start, Continue or Song Position. */
  let beats: number[] = [];
  let ready = -Infinity;
  let first = false;
  const output = new SimulatedOutput({ ...options, id: `${base}-out`, name }, (data, t) => {
    switch (data[0]) {
      case 0xfa:
        running = true;
        pulse = 0;
        beats = [];
        first = true;
        ready = options.startResponseMs === undefined ? -Infinity : t + options.startResponseMs;
        break;
      case 0xfb:
        running = true;
        beats = [];
        break;
      case 0xfc:
        running = false;
        break;
      case 0xf2:
        pulse = (data[1] | (data[2] << 7)) * 6;
        beats = [];
        break;
      case 0xf8:
        if (!running) break;
        if (pulse % PPQ === 0) beats.push(t);
        if (pulse % every === 0) play(t, pulse % PPQ);
        pulse++;
        break;
    }
  });

  function play(t: number, sub: number) {
    let at = t;
    const n = beats.length;
    if (lag > 0 && sub !== 0 && n >= lag + 1) at = beats[n - 1] + (sub * (beats[n - lag] - beats[n - 1 - lag])) / PPQ;
    let on = at + drawOffset();
    if (on < ready) {
      if (!first) return;
      on = ready;
    }
    first = false;
    on = Math.max(on, last);
    last = on + gate;
    input.emitAt(on, [0x90 | ch, note, vel]);
    input.emitAt(on + gate, [0x80 | ch, note, 0]);
  }

  return {
    output,
    input,
    setPulsesPerNote(n) {
      every = checkPulses(n);
    },
  };
}
