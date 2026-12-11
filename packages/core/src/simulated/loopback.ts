/**
 * A simulated loopback cable (Timing §6.3, §6.5): what goes into the output comes back on the input after a delay
 * drawn from a distribution, or is lost. The send timestamp is respected: the delay starts when the message leaves.
 */
import { simulatedId, SimulatedInput, SimulatedOutput, type SimulatedPortOptions } from './port';
import { eventRandom, sampler, seededRandom, type Distribution } from './random';

export interface LoopbackOptions extends SimulatedPortOptions {
  /** Delay from leaving the output to arriving at the input, ms. Negative draws count as 0. Default 0. */
  delay?: Distribution;
  /** Probability that a message is lost. Default 0. */
  loss?: number;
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
  const lossRng = eventRandom(options.seed ?? 1);
  const loss = options.loss ?? 0;
  const input = new SimulatedInput({ id: `${base}-in`, name, clock: options.clock });
  let lastArrival = -Infinity;
  const state = { lost: 0, sent: 0 };
  const output = new SimulatedOutput({ id: `${base}-out`, name, clock: options.clock }, (data, t) => {
    state.sent++;
    // Draw the delay for lost messages too, so the loss setting does not change the delays of the others
    // (loss has its own random stream for the same reason).
    const delay = Math.max(0, drawDelay());
    if (loss > 0 && lossRng.next() < loss) {
      state.lost++;
      return;
    }
    // A cable is serial: messages never overtake each other.
    const arrival = Math.max(t + delay, lastArrival);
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
