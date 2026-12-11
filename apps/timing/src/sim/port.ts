/**
 * Building blocks for simulated ports (Core spec §4.1): the same interface as hardware ports, timestamps on the
 * performance.now() timeline, driven by a TimerClock so tests run them in virtual time. Mirrors core's
 * simulated/port.ts.
 */
import { performanceClock } from './clock';
import { TimeQueue } from './queue';
import type { MidiInputPort, MidiMessageListener, MidiOutputPort, TimerClock } from './types';

let counter = 0;
/** A session-unique id for a simulated port. */
export const simulatedId = (base: string) => `sim-${base}-${++counter}`;

export interface SimulatedPortOptions {
  /** Default: performance.now() and setTimeout. Tests pass a VirtualClock. */
  clock?: TimerClock;
  id?: string;
  name?: string;
}

type Outgoing = { data: Uint8Array; after?: () => void };

/**
 * A simulated input. Messages are queued with their timestamp and delivered once the clock reaches it, each with
 * its own timestamp (like hardware, the timestamp never depends on when the listener runs).
 */
export class SimulatedInput implements MidiInputPort {
  readonly kind = 'simulated' as const;
  readonly direction = 'input' as const;
  readonly manufacturer = 'Miditools';
  state: 'connected' | 'disconnected' = 'connected';
  readonly id: string;
  readonly name: string;
  readonly clock: TimerClock;
  private listeners = new Set<MidiMessageListener>();
  private outbox = new TimeQueue<Outgoing>();
  private timer: { t: number; cancel: () => void } | null = null;

  constructor(options: SimulatedPortOptions & { id: string; name: string }) {
    this.id = options.id;
    this.name = options.name;
    this.clock = options.clock ?? performanceClock;
  }

  get listening() {
    return this.listeners.size > 0;
  }

  addListener(fn: MidiMessageListener): () => void {
    const first = this.listeners.size === 0;
    this.listeners.add(fn);
    if (first) this.active();
    return () => {
      if (this.listeners.delete(fn) && !this.listeners.size) this.idle();
    };
  }

  /** The first listener arrived. */
  protected active() {}

  /** The last listener went away. */
  protected idle() {}

  /** Queue a message for time `t`; `after` runs right after it is delivered (to generate the next one lazily). */
  emitAt(t: number, data: ArrayLike<number>, after?: () => void) {
    this.outbox.push(t, { data: Uint8Array.from(data), after });
    this.arm();
  }

  /** Deliver a message to the listeners with timestamp `t`. */
  protected deliver(t: number, data: Uint8Array) {
    const msg = { data, timeStamp: t };
    for (const fn of [...this.listeners]) fn(msg);
  }

  /** Drop queued messages (all, or those `keep` rejects). */
  protected dropQueued(keep?: (data: Uint8Array) => boolean) {
    if (keep) this.outbox.filter((o) => keep(o.data));
    else this.outbox.clear();
    this.arm();
  }

  private arm() {
    const t = this.outbox.peekTime();
    if (this.timer && this.timer.t === t) return;
    this.timer?.cancel();
    this.timer = null;
    if (t === Infinity) return;
    this.timer = { t, cancel: this.clock.at(t, () => this.flush()) };
  }

  private flush() {
    this.timer = null;
    const now = this.clock.now();
    // `after` may queue the next message; if that is already due (an accelerated clock jumped ahead) it goes out in
    // this same flush instead of costing another timer.
    while (this.outbox.peekTime() <= now) {
      const { t, item } = this.outbox.pop()!;
      this.deliver(t, item.data);
      item.after?.();
    }
    this.arm();
  }
}

/**
 * A simulated output. A message sent with a future timestamp waits, like in a driver's queue, until its time (and
 * `clear()` drops it); then the device behind the port receives it, with that time. Simulated time is always the
 * scheduled time, never the time a timer callback happens to run.
 */
export class SimulatedOutput implements MidiOutputPort {
  readonly kind = 'simulated' as const;
  readonly direction = 'output' as const;
  readonly manufacturer = 'Miditools';
  state: 'connected' | 'disconnected' = 'connected';
  readonly id: string;
  readonly name: string;
  readonly clock: TimerClock;
  private queue = new TimeQueue<Uint8Array>();
  private timer: { t: number; cancel: () => void } | null = null;

  constructor(
    options: SimulatedPortOptions & { id: string; name: string },
    private receive: (data: Uint8Array, t: number) => void,
  ) {
    this.id = options.id;
    this.name = options.name;
    this.clock = options.clock ?? performanceClock;
  }

  send(data: ArrayLike<number>, timestamp?: number) {
    // A timestamp already past (the caller ran late) still counts: the device hears the message at its scheduled
    // time, so callback lateness on an accelerated clock never shows up as timing.
    this.queue.push(timestamp ?? this.clock.now(), Uint8Array.from(data));
    this.flush();
  }

  clear() {
    this.queue.clear();
    this.timer?.cancel();
    this.timer = null;
  }

  /** Deliver everything due, in time order: a timer that fires late delivers its message and any later due ones. */
  private flush() {
    const now = this.clock.now();
    while (this.queue.peekTime() <= now) {
      const { t, item } = this.queue.pop()!;
      this.receive(item, t);
    }
    const next = this.queue.peekTime();
    if (this.timer && this.timer.t === next) return;
    this.timer?.cancel();
    this.timer = null;
    if (next === Infinity) return;
    this.timer = {
      t: next,
      cancel: this.clock.at(next, () => {
        this.timer = null;
        this.flush();
      }),
    };
  }
}
