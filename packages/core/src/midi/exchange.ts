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
  /** Cancels the exchange while it is queued or waiting for its answer. */
  signal?: AbortSignal;
}

/** No complete answer in time; `received` holds the parts that did arrive. */
export class SysexTimeoutError extends Error {
  constructor(readonly received: MidiMessage[], readonly expected: number) {
    super(`No answer in time: ${received.length} of ${expected} SysEx message${expected === 1 ? '' : 's'} received`);
    this.name = 'SysexTimeoutError';
  }
}

interface PortState {
  /** When the last request on this output went out. */
  sent?: number;
  /** The exchange in progress or queued last; the next one starts after it settles. */
  tail: Promise<unknown>;
}

const ports = new WeakMap<MidiOutputPort, PortState>();

const abortError = (signal: AbortSignal): Error =>
  signal.reason instanceof Error ? signal.reason : new DOMException('The SysEx exchange was aborted', 'AbortError');

/**
 * Sends `request` and resolves with the accepted replies, in arrival order. Exchanges on one output run one after
 * another: replies carry no request id, so two requests in flight on one device could take each other's answers.
 * `signal` aborts a queued or waiting exchange; an aborted one never sends once it is aborted, and the queue goes on.
 */
export function exchangeSysex(
  io: SysexPorts, request: ArrayLike<number>, options: SysexExchangeOptions = {},
): Promise<MidiMessage[]> {
  const clock = options.clock ?? performanceClock;
  const count = options.count ?? 1;
  const timeoutMs = options.timeoutMs ?? 2000;
  const accept = options.accept ?? (() => true);
  const { signal } = options;
  const data = Uint8Array.from(request);
  let state = ports.get(io.output);
  if (!state) ports.set(io.output, (state = { tail: Promise.resolve() }));
  const port = state;

  const run = () =>
    new Promise<MidiMessage[]>((resolve, reject) => {
      const got: MidiMessage[] = [];
      let cancelTimer = () => {};
      let cancelStart = () => {};
      let unlisten = () => {};
      let done = false;
      const finish = (err?: Error) => {
        if (done) return;
        done = true;
        cancelStart();
        cancelTimer();
        unlisten();
        signal?.removeEventListener('abort', onAbort);
        if (err) reject(err);
        else resolve(got);
      };
      const onAbort = () => finish(abortError(signal!));
      if (signal?.aborted) return onAbort();
      signal?.addEventListener('abort', onAbort);
      const arm = () => {
        cancelTimer();
        cancelTimer = clock.at(clock.now() + timeoutMs, () => finish(new SysexTimeoutError(got, count)));
      };
      const due = Math.max(clock.now(), port.sent === undefined ? -Infinity : port.sent + (options.paceMs ?? 0));
      cancelStart = clock.at(due, () => {
        cancelStart = () => {};
        if (done) return;
        if (count > 0) {
          // Listen before sending: a fast device can answer before send() returns.
          unlisten = io.input.addListener((msg) => {
            if (msg.data[0] !== 0xf0 || !accept(msg.data, got.length)) return;
            got.push(msg);
            if (got.length >= count) finish();
            else arm();
          });
        }
        port.sent = clock.now();
        try {
          io.output.send(data);
        } catch (err) {
          finish(err as Error);
          return;
        }
        if (count > 0) arm();
        else finish();
      });
    });

  const result = port.tail.then(run, run);
  port.tail = result.catch(() => undefined);
  return result;
}
