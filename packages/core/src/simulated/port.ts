/**
 * Building blocks for simulated ports (Core spec §4.1): the same interface as hardware ports, timestamps on the
 * performance.now() timeline, driven by a TimerClock so tests run them in virtual time.
 */
import type { MidiInputPort, MidiMessageListener, MidiOutputPort } from '../midi/types';
import { performanceClock, type TimerClock } from '../scheduler/clock';
import { TimeQueue } from '../scheduler/queue';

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
    this.listeners.add(fn);
    return () => {
      if (this.listeners.delete(fn) && !this.listeners.size) this.idle();
    };
  }

  /** The last listener went away. */
  protected idle() {}

  /** Queue a message for time `t`; `after` runs right after it is delivered (to generate the next one lazily). */
  emitAt(t: number, data: ArrayLike<number>, after?: () => void) {
    this.outbox.push(t, { data: Uint8Array.from(data), after });
    this.arm();
  }

  /** Deliver a message now, ahead of anything queued. */
  protected deliver(t: number, data: ArrayLike<number>) {
    const msg = { data: Uint8Array.from(data), timeStamp: t };
    for (const fn of [...this.listeners]) fn(msg);
  }

  /** Drop queued messages (all, or those `keep` rejects). */
  protected dropQueued(keep?: (data: Uint8Array) => boolean) {
    if (keep) this.outbox.filter((o) => keep(o.data));
    else this.outbox.clear();
    this.arm();
  }

  /** Queued messages, earliest first, without removing them. */
  protected queued(): { t: number; data: Uint8Array }[] {
    const copy = new TimeQueue<Outgoing>();
    const out: { t: number; data: Uint8Array }[] = [];
    for (let e = this.outbox.pop(); e; e = this.outbox.pop()) {
      out.push({ t: e.t, data: e.item.data });
      copy.push(e.t, e.item);
    }
    this.outbox = copy;
    return out;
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
 * `clear()` drops it); then the device behind the port receives it, with that time.
 */
export class SimulatedOutput implements MidiOutputPort {
  readonly kind = 'simulated' as const;
  readonly direction = 'output' as const;
  readonly manufacturer = 'Miditools';
  state: 'connected' | 'disconnected' = 'connected';
  readonly id: string;
  readonly name: string;
  readonly clock: TimerClock;
  private pending = new Set<() => void>();

  constructor(
    options: SimulatedPortOptions & { id: string; name: string },
    private receive: (data: Uint8Array, t: number) => void,
  ) {
    this.id = options.id;
    this.name = options.name;
    this.clock = options.clock ?? performanceClock;
  }

  send(data: ArrayLike<number>, timestamp?: number) {
    const bytes = Uint8Array.from(data);
    const now = this.clock.now();
    if (timestamp === undefined || timestamp <= now) {
      this.receive(bytes, now);
      return;
    }
    const cancel = this.clock.at(timestamp, () => {
      this.pending.delete(cancel);
      this.receive(bytes, timestamp);
    });
    this.pending.add(cancel);
  }

  clear() {
    for (const cancel of this.pending) cancel();
    this.pending.clear();
    return true;
  }
}
