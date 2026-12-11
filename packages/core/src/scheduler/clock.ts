/**
 * Time for the scheduler and the simulated ports: the master clock is performance.now() in ms (Core spec §4.2).
 * Tests swap in a VirtualClock, so hours of simulated MIDI run instantly and deterministically.
 */
import { TimeQueue } from './queue';
import type { TickSource } from './ticks';

export interface TimerClock {
  /** Now, ms on the performance.now() timeline. */
  now(): number;
  /** Run `fn` once at time `t` (at once if `t` has passed). Returns a cancel function. */
  at(t: number, fn: () => void): () => void;
}

export const performanceClock: TimerClock = {
  now: () => performance.now(),
  at(t, fn) {
    const id = setTimeout(fn, Math.max(0, t - performance.now()));
    return () => clearTimeout(id);
  },
};

/** Virtual time that only moves when told to; timers run in time order as it passes them. */
export class VirtualClock implements TimerClock {
  private t: number;
  private timers = new TimeQueue<{ fn: () => void; cancelled: boolean }>();

  constructor(start = 0) {
    this.t = start;
  }

  now() {
    return this.t;
  }

  at(t: number, fn: () => void): () => void {
    const timer = { fn, cancelled: false };
    this.timers.push(Math.max(t, this.t), timer);
    return () => {
      timer.cancelled = true;
    };
  }

  /** Move time forward to `t`, running every timer due on the way at its own time. */
  advanceTo(t: number) {
    while (this.timers.peekTime() <= t) {
      const next = this.timers.pop()!;
      this.t = Math.max(this.t, next.t);
      if (!next.item.cancelled) next.item.fn();
    }
    this.t = Math.max(this.t, t);
  }

  advance(ms: number) {
    this.advanceTo(this.t + ms);
  }

  /** A tick source on this clock, for a Scheduler under test. */
  ticks(): TickSource {
    return clockTicks(this);
  }
}

/** Ticks from any TimerClock (a VirtualClock, or an accelerated clock of a tool's own). */
export function clockTicks(clock: TimerClock): TickSource {
  let cancel: (() => void) | null = null;
  const halt = () => {
    cancel?.();
    cancel = null;
  };
  return {
    start: (intervalMs, onTick) => {
      cancel?.();
      const loop = () => {
        cancel = clock.at(clock.now() + intervalMs, loop);
        onTick();
      };
      cancel = clock.at(clock.now() + intervalMs, loop);
    },
    pause: halt,
    stop: halt,
  };
}
