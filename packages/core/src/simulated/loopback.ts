/**
 * A simulated loopback cable (Timing §6.3, §6.5): what goes into the output comes back on the input after a delay
 * drawn from a distribution, or is lost. The send timestamp is respected: the delay starts when the message leaves.
 * With `byteMs` the link is serial like a DIN cable: bytes leave one at a time, so a dense stream on the output
 * queues up in front of later messages, and an interface with a small buffer (`queueLimitBytes`) loses messages.
 */
import { simulatedId, SimulatedInput, SimulatedOutput, type SimulatedPortOptions } from './port';
import { eventRandom, sampler, seededRandom, type Distribution } from './random';

/** One byte on a DIN cable: 10 bits (start, 8 data, stop) at 31,250 baud. */
export const DIN_BYTE_MS = 0.32;

export interface LoopbackOptions extends SimulatedPortOptions {
  /** Delay after the message's last byte left the output until it arrives at the input, ms. Negative draws count as 0. Default 0. */
  delay?: Distribution;
  /** Probability that a message is lost. Default 0. */
  loss?: number;
  /** Wire time per byte, ms. Default 0: an ideal link. `DIN_BYTE_MS` for a DIN cable. */
  byteMs?: number;
  /** A message sent while more than this many bytes wait on the wire is lost (counted in `overflowed`). Default: no limit. */
  queueLimitBytes?: number;
  seed?: number;
}

export interface Loopback {
  output: SimulatedOutput;
  input: SimulatedInput;
  /** Messages lost at random (`loss`). */
  readonly lost: number;
  /** Messages lost because the wire queue was over `queueLimitBytes`. */
  readonly overflowed: number;
  /** Messages sent so far. */
  readonly sent: number;
}

export function createLoopback(options: LoopbackOptions = {}): Loopback {
  const name = options.name ?? 'Loopback (simulated)';
  const base = options.id ?? simulatedId('loopback');
  const drawDelay = sampler(options.delay ?? 0, seededRandom(options.seed ?? 1));
  const lossRng = eventRandom(options.seed ?? 1);
  const loss = options.loss ?? 0;
  const byteMs = options.byteMs ?? 0;
  const limit = options.queueLimitBytes ?? Infinity;
  if (!(byteMs >= 0)) throw new RangeError(`loopback: byteMs must be >= 0 (got ${options.byteMs})`);
  const input = new SimulatedInput({ ...options, id: `${base}-in`, name });
  let lastArrival = -Infinity;
  /** When the wire is free again: the end of the last queued byte. */
  let wireFree = -Infinity;
  const state = { lost: 0, overflowed: 0, sent: 0 };
  const output = new SimulatedOutput({ ...options, id: `${base}-out`, name }, (data, t) => {
    state.sent++;
    // Draw the delay for lost messages too, so the loss setting does not change the delays of the others
    // (loss has its own random stream for the same reason).
    const delay = Math.max(0, drawDelay());
    if (loss > 0 && lossRng.next() < loss) {
      state.lost++;
      return;
    }
    const queuedBytes = byteMs > 0 ? Math.max(0, wireFree - t) / byteMs : 0;
    // The epsilon keeps float error in the division from counting a byte that is not there.
    if (queuedBytes > limit + 1e-9) {
      state.overflowed++;
      return;
    }
    const wireEnd = Math.max(t, wireFree) + data.length * byteMs;
    wireFree = wireEnd;
    // A cable is serial: messages never overtake each other.
    const arrival = Math.max(wireEnd + delay, lastArrival);
    lastArrival = arrival;
    input.emitAt(arrival, data);
  });
  return {
    output,
    input,
    get lost() {
      return state.lost;
    },
    get overflowed() {
      return state.overflowed;
    },
    get sent() {
      return state.sent;
    },
  };
}
