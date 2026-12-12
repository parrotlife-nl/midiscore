/**
 * One SysEx request and its answer (Librarian §6, Profiles' SysEx sandbox, Identity Requests): send a message, collect
 * the SysEx replies that belong to it until enough have arrived, with a timeout and pacing between requests.
 */
import { performanceClock, type TimerClock } from '../scheduler/clock';
import type { MidiInputPort, MidiMessage, MidiOutputPort } from './types';

/** The input the device answers on and the output it listens to. */
export interface SysexPorts {
  input: MidiInputPort;
  output: MidiOutputPort;
}

export interface SysexExchangeOptions {
  /** Whether a SysEx message is (the next) part of the answer; `index` counts the parts accepted so far. Default: all. */
  accept?: (data: Uint8Array, index: number) => boolean;
  /** Parts that make up the answer. Default 1; 0 sends without waiting. */
  count?: number;
  /** Longest wait for the next part, from sending or from the last part, ms. Default 2000. */
  timeoutMs?: number;
  /**
   * Least time between two requests on the same output, ms. Devices drop requests that come too fast, and the pause
   * must hold across calls (a backup reads slot after slot), so it is kept per output port.
   */
  paceMs?: number;
  /** Default performance.now() and setTimeout; tests pass the simulated ports' VirtualClock. */
  clock?: TimerClock;
}

/** No complete answer in time; `received` holds the parts that did arrive. */
export class SysexTimeoutError extends Error {
  constructor(readonly received: MidiMessage[], readonly expected: number) {
    super(`No answer in time: ${received.length} of ${expected} SysEx message${expected === 1 ? '' : 's'} received`);
    this.name = 'SysexTimeoutError';
  }
}

const lastSent = new WeakMap<MidiOutputPort, number>();

/** Sends `request` (once the pace allows) and resolves with the accepted replies, in arrival order. */
export function exchangeSysex(ports: SysexPorts, request: ArrayLike<number>, options: SysexExchangeOptions = {}): Promise<MidiMessage[]> {
  const clock = options.clock ?? performanceClock;
  const count = options.count ?? 1;
  const timeoutMs = options.timeoutMs ?? 2000;
  const accept = options.accept ?? (() => true);
  const data = Uint8Array.from(request);
  const previous = lastSent.get(ports.output);
  const due = Math.max(clock.now(), previous === undefined ? -Infinity : previous + (options.paceMs ?? 0));
  // Reserve the slot now, so a second call made before this one sends still waits its turn.
  lastSent.set(ports.output, due);

  return new Promise((resolve, reject) => {
    const got: MidiMessage[] = [];
    let cancelTimer = () => {};
    let unlisten = () => {};
    const finish = (err?: Error) => {
      cancelTimer();
      unlisten();
      if (err) reject(err);
      else resolve(got);
    };
    const arm = () => {
      cancelTimer();
      cancelTimer = clock.at(clock.now() + timeoutMs, () => finish(new SysexTimeoutError(got, count)));
    };
    clock.at(due, () => {
      if (count > 0) {
        // Listen before sending: a fast device can answer before send() returns.
        unlisten = ports.input.addListener((msg) => {
          if (msg.data[0] !== 0xf0 || !accept(msg.data, got.length)) return;
          got.push(msg);
          if (got.length >= count) finish();
          else arm();
        });
      }
      try {
        ports.output.send(data);
      } catch (err) {
        finish(err as Error);
        return;
      }
      if (count > 0) arm();
      else finish();
    });
  });
}
