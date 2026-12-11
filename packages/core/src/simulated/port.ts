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
  /**
   * Whether SysEx may pass, as if the tool had asked for it (Core spec §4.1). Default false: sending or emitting a
   * SysEx message then throws an InvalidAccessError, like Web MIDI. MidiHub.add sets it to the hub's `sysex`.
   */
  sysex?: boolean;
  /**
   * Inputs: floor delivered timestamps to this grid, ms (1 = the coarse stamps some browsers and OSes give), so the
   * precision self-test can be exercised. Default: exact timestamps.
   */
  timestampGridMs?: number;
}

/** Web MIDI's answer to SysEx on access granted without it. */
function refuseSysex(data: ArrayLike<number>, sysex: boolean, port: string) {
  if (!sysex && data[0] === 0xf0) throw new DOMException(`${port}: SysEx was not requested`, 'InvalidAccessError');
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
  sysex: boolean;
  readonly timestampGridMs: number;
  private listeners = new Set<MidiMessageListener>();
  private outbox = new TimeQueue<Outgoing>();
  private timer: { t: number; cancel: () => void } | null = null;

  constructor(options: SimulatedPortOptions & { id: string; name: string }) {
    this.id = options.id;
    this.name = options.name;
    this.clock = options.clock ?? performanceClock;
    this.sysex = !!options.sysex;
    this.timestampGridMs = options.timestampGridMs ?? 0;
    if (!(this.timestampGridMs >= 0)) throw new RangeError(`${this.name}: timestampGridMs must be >= 0 (got ${options.timestampGridMs})`);
  }

  get listening() {
    return this.listeners.size > 0;
  }

  addListener(fn: MidiMessageListener): () => void {
    const first = !this.listeners.size;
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
    refuseSysex(data, this.sysex, this.name);
    this.outbox.push(t, { data: Uint8Array.from(data), after });
    this.arm();
  }

  /** Deliver a message now, ahead of anything queued. */
  protected deliver(t: number, data: ArrayLike<number>) {
    const g = this.timestampGridMs;
    // The epsilon keeps a time already on the grid from being floored a step down by float error.
    const timeStamp = g > 0 ? Math.floor(t / g + 1e-9) * g : t;
    const msg = { data: Uint8Array.from(data), timeStamp };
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
 * `clear()` drops it); then the device behind the port receives it, with that time. One time-ordered queue with
 * one timer, as in SimulatedInput: a timer per message would deliver out of order whenever timers fire late.
 */
export class SimulatedOutput implements MidiOutputPort {
  readonly kind = 'simulated' as const;
  readonly direction = 'output' as const;
  readonly manufacturer = 'Miditools';
  state: 'connected' | 'disconnected' = 'connected';
  readonly id: string;
  readonly name: string;
  readonly clock: TimerClock;
  sysex: boolean;
  private queue = new TimeQueue<Uint8Array>();
  private timer: { t: number; cancel: () => void } | null = null;

  constructor(
    options: SimulatedPortOptions & { id: string; name: string },
    private receive: (data: Uint8Array, t: number) => void,
  ) {
    this.id = options.id;
    this.name = options.name;
    this.clock = options.clock ?? performanceClock;
    this.sysex = !!options.sysex;
  }

  send(data: ArrayLike<number>, timestamp?: number) {
    refuseSysex(data, this.sysex, this.name);
    const bytes = Uint8Array.from(data);
    const now = this.clock.now();
    if (timestamp === undefined) {
      this.flush();
      this.receive(bytes, now);
      return;
    }
    // A past timestamp goes out at once but keeps its time, so accelerated simulated runs stay deterministic
    // however late the sender is; what is queued for earlier goes first.
    this.queue.push(timestamp, bytes);
    if (timestamp <= now) this.flush();
    else this.arm();
  }

  clear() {
    this.queue.clear();
    this.arm();
    return true;
  }

  private arm() {
    const t = this.queue.peekTime();
    if (this.timer && this.timer.t === t) return;
    this.timer?.cancel();
    this.timer = null;
    if (t === Infinity) return;
    this.timer = { t, cancel: this.clock.at(t, () => this.flush()) };
  }

  private flush() {
    this.timer?.cancel();
    this.timer = null;
    const now = this.clock.now();
    while (this.queue.peekTime() <= now) {
      const { t, item } = this.queue.pop()!;
      this.receive(item, t);
    }
    this.arm();
  }
}
