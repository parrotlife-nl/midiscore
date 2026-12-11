/**
 * A simulated device that follows clock (Timing §6.2): it receives clock on the port Timing sends to and, while
 * running, plays a note every `pulsesPerNote` pulses on the port Timing listens to. Mirrors core's
 * simulated/follower.ts, plus a start response and a lag before it tracks a tempo change: like a real sequencer it
 * places the notes inside a beat with its own tempo estimate, which only catches up `lagBeats` beats later.
 */
import { simulatedId, SimulatedInput, SimulatedOutput, type SimulatedPortOptions } from './port';
import { sampler, seededRandom, type Distribution } from './random';

export interface FollowerOptions extends SimulatedPortOptions {
  /** Offset of each note from its pulse, ms: the constant delay plus the spread. Default 0. */
  offset?: Distribution;
  /** Pulses per note: 6 = sixteenths, 24 = quarters. Default 6. */
  pulsesPerNote?: number;
  /** Extra delay of the first note after Start, ms. Default 0. */
  startLatency?: number;
  /** Beats before the device's tempo estimate follows a tempo change. Default 0 (notes sit right on their pulse). */
  lagBeats?: number;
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
  /** Notes every 6 (16ths) or 24 (beats) pulses; may change between runs. */
  pulsesPerNote: number;
}

const PPQ = 24;

export function createFollower(options: FollowerOptions = {}): Follower {
  const name = options.name ?? 'Follower (simulated)';
  const base = options.id ?? simulatedId('follower');
  const drawOffset = sampler(options.offset ?? 0, seededRandom(options.seed ?? 1));
  const lag = options.lagBeats ?? 0;
  const ch = (options.channel ?? 9) & 15;
  const note = options.note ?? 37;
  const vel = options.velocity ?? 100;
  const gate = options.gateMs ?? 20;
  const input = new SimulatedInput({ id: `${base}-in`, name, clock: options.clock });
  let running = false;
  let pulse = 0;
  let last = -Infinity;
  let firstNote = false;
  let beats: number[] = [];
  let prevPulse = -Infinity;
  let pulseMs = 0;
  const follower: Follower = {
    pulsesPerNote: options.pulsesPerNote ?? 6,
    input,
    output: new SimulatedOutput({ id: `${base}-out`, name, clock: options.clock }, (data, t) => {
      switch (data[0]) {
        case 0xfa:
          running = true;
          pulse = 0;
          firstNote = true;
          beats = [];
          break;
        case 0xfb:
          running = true;
          break;
        case 0xfc:
          running = false;
          break;
        case 0xf8: {
          if (prevPulse > -Infinity) pulseMs = t - prevPulse;
          prevPulse = t;
          if (!running) break;
          const sub = pulse % PPQ;
          if (sub === 0) beats.push(t);
          if (pulse % follower.pulsesPerNote === 0) {
            let at = t;
            const n = beats.length;
            if (lag > 0 && sub !== 0 && n >= 1) {
              // Position inside the beat from the tempo the device believed `lag` beats ago.
              const est = n >= lag + 2 ? (beats[n - 1 - lag]! - beats[n - 2 - lag]!) / PPQ : pulseMs;
              at = beats[n - 1]! + sub * est;
            }
            let on = at + drawOffset();
            if (firstNote) on += options.startLatency ?? 0;
            firstNote = false;
            on = Math.max(on, last);
            last = on + gate;
            input.emitAt(on, [0x90 | ch, note, vel]);
            input.emitAt(on + gate, [0x80 | ch, note, 0]);
          }
          pulse++;
          break;
        }
      }
    }),
  };
  return follower;
}
