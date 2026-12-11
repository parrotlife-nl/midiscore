/**
 * A simulated loopback cable (Timing §6.3, §6.5): what goes into the output comes back on the input after a delay
 * drawn from a distribution, or is lost. Mirrors core's simulated/loopback.ts, plus DIN serialisation: bytes leave
 * one at a time (≈ 0.32 ms each at 31.25 kbaud), so a CC stream on the same output queues up in front of the pings,
 * and an interface with a small buffer may lose messages when that queue grows.
 */
import { simulatedId, SimulatedInput, SimulatedOutput, type SimulatedPortOptions } from './port';
import { sampler, seededRandom, type Distribution } from './random';

/** One byte on a DIN cable: 10 bits at 31,250 baud. */
export const DIN_BYTE_MS = 0.32;

export interface LoopbackOptions extends SimulatedPortOptions {
  /** Delay from leaving the output to arriving at the input, ms. Negative draws count as 0. Default 0. */
  delay?: Distribution;
  /** Probability that a message is lost. Default 0. */
  loss?: number;
  /** Wire time per byte, ms; 0 (default) is an ideal link, DIN_BYTE_MS a DIN cable. */
  byteMs?: number;
  /** A message that finds more than `bytes` bytes queued in front of it is lost with probability `loss`. */
  overflow?: { bytes: number; loss: number };
  seed?: number;
}

export interface Loopback {
  output: SimulatedOutput;
  input: SimulatedInput;
  /** Messages lost so far. */
  readonly lost: number;
  /** Messages sent so far. */
  readonly sent: number;
}

export function createLoopback(options: LoopbackOptions = {}): Loopback {
  const name = options.name ?? 'Loopback (simulated)';
  const base = options.id ?? simulatedId('loopback');
  const rng = seededRandom(options.seed ?? 1);
  const drawDelay = sampler(options.delay ?? 0, rng);
  const loss = options.loss ?? 0;
  const byteMs = options.byteMs ?? 0;
  const input = new SimulatedInput({ id: `${base}-in`, name, clock: options.clock });
  let lastArrival = -Infinity;
  /** When the wire is free again: the end of the last queued byte. */
  let wireFree = -Infinity;
  const state = { lost: 0, sent: 0 };
  const output = new SimulatedOutput({ id: `${base}-out`, name, clock: options.clock }, (data, t) => {
    state.sent++;
    // Draw the delay and the coins for lost messages too, so loss settings do not change the delays of the others.
    const delay = Math.max(0, drawDelay());
    const lossCoin = rng.next();
    const overflowCoin = rng.next();
    if (loss > 0 && lossCoin < loss) {
      state.lost++;
      return;
    }
    const queuedBytes = byteMs > 0 ? Math.max(0, wireFree - t) / byteMs : 0;
    if (options.overflow && queuedBytes > options.overflow.bytes && overflowCoin < options.overflow.loss) {
      state.lost++;
      return;
    }
    const leaves = Math.max(t, wireFree);
    wireFree = leaves + data.length * byteMs;
    // A cable is serial: messages never overtake each other.
    const arrival = Math.max(wireFree + delay, lastArrival);
    lastArrival = arrival;
    input.emitAt(arrival, data);
  });
  return {
    output,
    input,
    get lost() {
      return state.lost;
    },
    get sent() {
      return state.sent;
    },
  };
}
