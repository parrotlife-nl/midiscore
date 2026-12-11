/**
 * The one scheduler for all tools (Core spec §4.2). Events sit at absolute times on the performance.now() timeline;
 * whatever falls within the look-ahead (about 200 ms) is handed over early: MIDI goes to the output port with its
 * timestamp, so the browser sends it on time even when the page is busy, and callbacks run with their time so they
 * can schedule audio. A worker tick refills the look-ahead, because main-thread timers stall in hidden tabs.
 */
import type { MidiOutputPort } from '../midi/types';
import { performanceClock, type TimerClock } from './clock';
import { MidiClock, type MidiClockOptions } from './midiclock';
import { TimeQueue } from './queue';
import { workerTicks, type TickSource } from './ticks';

export type ScheduledEvent =
  | { t: number; output: MidiOutputPort; data: ArrayLike<number> }
  /** Runs up to the look-ahead before `t`; `late` when it runs after `t`. */
  | { t: number; call: (t: number, late: boolean) => void };

/** A generator of events, pulled on every refill. */
export interface EventSource {
  /** Every not yet returned event with t < `before`, in time order. Later events are kept for the next pull. */
  pull(before: number): ScheduledEvent[];
  /** True once the source will never return another event; the scheduler then drops it. */
  readonly done: boolean;
}

export interface ScheduleHandle {
  cancel(): void;
}

/** One event as it was handed over. */
export interface SentEvent {
  /** The time it was scheduled for. */
  t: number;
  /** Clock time when it was handed to the port or run. */
  at: number;
  /** Handed over after `t`: MIDI then goes out at once (its timestamp `t` has passed). */
  late: boolean;
  output?: MidiOutputPort;
  data?: Uint8Array;
}

export interface SchedulerStats {
  /** Events handed over. */
  sent: number;
  /** Events handed over after their time (a refill came too late, or the event was scheduled in the past). */
  late: number;
  /** Largest lateness seen, ms. */
  maxLateMs: number;
  refills: number;
}

export interface SchedulerOptions {
  /** How far ahead events are handed over, ms. Default 200. */
  lookAheadMs?: number;
  /** Refill interval, ms. Default 25. */
  intervalMs?: number;
  /** Default: performance.now(). Tests pass a VirtualClock. */
  clock?: TimerClock;
  /** Default: a worker (main-thread timers where workers are refused). Tests pass VirtualClock.ticks(). */
  ticks?: TickSource;
}

export interface PatternOptions {
  /** Time of repetition 0, ms. */
  start: number;
  intervalMs: number;
  /** Number of repetitions; endless when omitted. */
  count?: number;
  /** The events of repetition `i`, which starts at `t`. */
  events: (i: number, t: number) => ScheduledEvent[];
}

type Entry = { ev: ScheduledEvent; handle: { cancelled: boolean } };

export class Scheduler {
  readonly lookAheadMs: number;
  readonly intervalMs: number;
  readonly clock: TimerClock;
  stats: SchedulerStats = { sent: 0, late: 0, maxLateMs: 0, refills: 0 };
  private ticks: TickSource;
  private ticking = false;
  /** stop() left events before its time to go out; once they have, the tick source is released, not just paused. */
  private ending = false;
  private refilling = false;
  /** Set when something is scheduled or added during a refill, so the refill loop picks it up at once. */
  private again = false;
  /** Events of the refill in progress; stop() empties it so nothing more goes out. */
  private batch = new TimeQueue<Entry>();
  private queue = new TimeQueue<Entry>();
  private sources: { src: EventSource; handle: { cancelled: boolean } }[] = [];
  private used = new Set<MidiOutputPort>();
  /** Time of the `at()` callback running now, so stop() from it ends at the callback's time, not early. */
  private calling: number | null = null;
  /** MIDI handed to ports with a future timestamp; stop(t) re-sends the part before t after clearing the ports. */
  private inFlight: { t: number; output: MidiOutputPort; data: Uint8Array }[] = [];
  private sentListeners = new Set<(e: SentEvent) => void>();

  constructor(options: SchedulerOptions = {}) {
    this.lookAheadMs = options.lookAheadMs ?? 200;
    this.intervalMs = options.intervalMs ?? 25;
    this.clock = options.clock ?? performanceClock;
    this.ticks = options.ticks ?? workerTicks();
  }

  now() {
    return this.clock.now();
  }

  /** Send one MIDI message at `t`. */
  send(output: MidiOutputPort, data: ArrayLike<number>, t: number): ScheduleHandle {
    return this.schedule({ t, output, data });
  }

  /** Run `fn(t, late)` once, up to the look-ahead before `t` (to schedule audio; UI should wait until `t` itself). */
  at(t: number, fn: (t: number, late: boolean) => void): ScheduleHandle {
    return this.schedule({ t, call: fn });
  }

  schedule(ev: ScheduledEvent): ScheduleHandle {
    const handle = { cancelled: false };
    this.queue.push(ev.t, { ev, handle });
    // Used again after stop(): idle means pause once more.
    this.ending = false;
    this.wake(ev.t);
    return { cancel: () => (handle.cancelled = true) };
  }

  /** Add a generator; it is pulled on every refill until it is done or cancelled. */
  add(src: EventSource): ScheduleHandle {
    const handle = { cancelled: false };
    this.sources.push({ src, handle });
    this.ending = false;
    this.wake(-Infinity);
    return { cancel: () => (handle.cancelled = true) };
  }

  /** A repeating pattern: `events(i, t)` for repetition i at start + i × interval. */
  pattern(options: PatternOptions): ScheduleHandle {
    let i = 0;
    const src: EventSource = {
      get done() {
        return options.count !== undefined && i >= options.count;
      },
      pull(before) {
        const out: ScheduledEvent[] = [];
        while (!src.done && options.start + i * options.intervalMs < before) {
          out.push(...options.events(i, options.start + i * options.intervalMs));
          i++;
        }
        return out;
      },
    };
    return this.add(src);
  }

  /** MIDI clock (24 ppq) with Start, Stop, Continue, Song Position and tempo changes, to one or more outputs. */
  midiClock(outputs: MidiOutputPort | MidiOutputPort[], options: MidiClockOptions): MidiClock {
    const clock = new MidiClock(Array.isArray(outputs) ? outputs : [outputs], options, () => this.clock.now(), () => this.wake(-Infinity));
    this.add(clock);
    return clock;
  }

  /** Called with every event as it is handed over (Timing keeps the scheduled times as its reference). */
  onSent(fn: (e: SentEvent) => void): () => void {
    this.sentListeners.add(fn);
    return () => this.sentListeners.delete(fn);
  }

  /**
   * End at `t` (default: now, or the callback's own time when called from an `at()` callback): nothing scheduled at or after `t` goes out, everything before it still does.
   * Safe from an `at()` callback, which runs up to the look-ahead early: ports are cleared, because Web MIDI cannot
   * take back single messages, and what was already handed over for before `t` is sent again. A port that cannot
   * clear (Chrome has no MIDIOutput.clear()) keeps what it was handed: up to the look-ahead after `t` still goes out.
   * Notes still sounding and a running MIDI clock at `t` are the caller's to end (note-offs, All Notes Off, Stop at `t`).
   */
  stop(t = this.calling ?? this.clock.now()) {
    const before = (ev: ScheduledEvent) => ev.t < t;
    this.queue.filter((e) => before(e.ev));
    this.batch.filter((e) => before(e.ev));
    // Sources end here; whatever they still have before `t` waits in the queue.
    // Their handles stay as they are: queued events carry them, and those before `t` must still go out.
    for (const s of this.sources) {
      if (!s.handle.cancelled) for (const ev of s.src.pull(t)) if (before(ev)) this.queue.push(ev.t, { ev, handle: s.handle });
    }
    this.sources = [];
    const now = this.clock.now();
    const cleared = new Set([...this.used].filter((o) => o.clear()));
    // Only ports that dropped their queue get the part before `t` again; the others still hold it.
    const resend = this.inFlight.filter((e) => e.t > now && e.t < t && cleared.has(e.output));
    this.inFlight = [];
    for (const e of resend) this.handOver(e.output, e.data, e.t);
    if (!this.queue.size && !this.batch.size) {
      this.used.clear();
      this.ticks.stop();
      this.ticking = false;
      this.ending = false;
    } else this.ending = true;
  }

  /** Hand over everything within the look-ahead. Runs on every tick; public so tests can drive it. */
  refill() {
    if (this.refilling) return;
    this.refilling = true;
    try {
      this.stats.refills++;
      const now = this.clock.now();
      const horizon = now + this.lookAheadMs;
      this.inFlight = this.inFlight.filter((e) => e.t > now);
      const batch = this.batch;
      do {
        this.again = false;
        this.sources = this.sources.filter((s) => {
          if (s.handle.cancelled) return false;
          for (const ev of s.src.pull(horizon)) {
            // A source may return events past the horizon (a note-off after its note-on); they wait in the queue.
            if (ev.t < horizon) batch.push(ev.t, { ev, handle: s.handle });
            else this.queue.push(ev.t, { ev, handle: s.handle });
          }
          return !s.src.done;
        });
        while (this.queue.peekTime() < horizon) {
          const e = this.queue.pop()!.item;
          if (!e.handle.cancelled) batch.push(e.ev.t, e);
        }
        while (batch.size) {
          const e = batch.pop()!.item;
          if (!e.handle.cancelled) this.dispatch(e.ev);
        }
        // Callbacks may schedule events or add sources within the look-ahead.
      } while (this.again || this.queue.peekTime() < horizon);
      if (!this.queue.size && !this.sources.length) {
        // Idle: pause, so sparse one-off events do not create and end a worker each.
        if (this.ending) this.ticks.stop();
        else this.ticks.pause();
        this.ending = false;
        this.ticking = false;
      }
    } finally {
      this.refilling = false;
    }
  }

  private dispatch(ev: ScheduledEvent) {
    // Read per event, so a slow callback earlier in the batch shows up as lateness of the events after it.
    const now = this.clock.now();
    const late = ev.t < now;
    this.stats.sent++;
    if (late) {
      this.stats.late++;
      this.stats.maxLateMs = Math.max(this.stats.maxLateMs, now - ev.t);
    }
    let sent: SentEvent;
    if ('output' in ev) {
      const data = ev.data instanceof Uint8Array ? ev.data : Uint8Array.from(ev.data);
      // A late event keeps its timestamp: Web MIDI sends a past one at once, and simulated ports keep the time,
      // so a run's result does not depend on how late the page was.
      if (late) {
        this.used.add(ev.output);
        ev.output.send(data, ev.t);
      } else this.handOver(ev.output, data, ev.t);
      sent = { t: ev.t, at: now, late, output: ev.output, data };
    } else {
      this.calling = ev.t;
      try {
        ev.call(ev.t, late);
      } finally {
        this.calling = null;
      }
      sent = { t: ev.t, at: now, late };
    }
    for (const fn of this.sentListeners) fn(sent);
  }

  private handOver(output: MidiOutputPort, data: Uint8Array, t: number) {
    this.used.add(output);
    this.inFlight.push({ t, output, data });
    output.send(data, t);
  }

  /** Something new was scheduled at `t`: start ticking, and hand it over now if it is already within reach. */
  private wake(t: number) {
    if (!this.ticking) {
      this.ticking = true;
      this.ticks.start(this.intervalMs, () => this.refill());
    }
    if (t < this.clock.now() + this.lookAheadMs) {
      if (this.refilling) this.again = true;
      else this.refill();
    }
  }
}
