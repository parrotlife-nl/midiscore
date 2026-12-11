/**
 * A simulated device that follows clock (Timing §6.2): it receives clock on its output side and, while running,
 * plays a note every `pulsesPerNote` pulses, offset from the pulse by a draw from a distribution.
 */
import { simulatedId, SimulatedInput, SimulatedOutput, type SimulatedPortOptions } from './port';
import { sampler, seededRandom, type Distribution } from './random';

export interface FollowerOptions extends SimulatedPortOptions {
  /** Offset of each note from its pulse, ms. Default 0. */
  offset?: Distribution;
  /** Pulses per note: 6 = sixteenths, 24 = quarters. Default 6. */
  pulsesPerNote?: number;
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
}

export function createFollower(options: FollowerOptions = {}): Follower {
  const name = options.name ?? 'Follower (simulated)';
  const base = options.id ?? simulatedId('follower');
  const drawOffset = sampler(options.offset ?? 0, seededRandom(options.seed ?? 1));
  const every = options.pulsesPerNote ?? 6;
  const ch = (options.channel ?? 9) & 15;
  const note = options.note ?? 37;
  const vel = options.velocity ?? 100;
  const gate = options.gateMs ?? 20;
  const input = new SimulatedInput({ id: `${base}-in`, name, clock: options.clock });
  let running = false;
  let pulse = 0;
  let last = -Infinity;
  const output = new SimulatedOutput({ id: `${base}-out`, name, clock: options.clock }, (data, t) => {
    switch (data[0]) {
      case 0xfa:
        running = true;
        pulse = 0;
        break;
      case 0xfb:
        running = true;
        break;
      case 0xfc:
        running = false;
        break;
      case 0xf2:
        pulse = (data[1] | (data[2] << 7)) * 6;
        break;
      case 0xf8:
        if (running) {
          if (pulse % every === 0) {
            const on = Math.max(t + drawOffset(), last);
            last = on + gate;
            input.emitAt(on, [0x90 | ch, note, vel]);
            input.emitAt(on + gate, [0x80 | ch, note, 0]);
          }
          pulse++;
        }
        break;
    }
  });
  return { output, input };
}
