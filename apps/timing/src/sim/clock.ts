/**
 * Time for the scheduler, the simulated ports and the runners: performance.now() in ms (Core spec §4.2). Tests use a
 * VirtualClock so minutes of simulated MIDI run instantly; the UI and e2e can run simulated ports faster than real
 * time with an AcceleratedClock. Mirrors core's scheduler/clock.ts.
 */
import { TimeQueue } from './queue';
import type { TimerClock } from './types';

export type { TimerClock } from './types';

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
}

/**
 * Real time sped up: now = t0 + (performance.now() − t0) × speed, so a 2-minute simulated run takes 2 / speed
 * minutes. Only for simulated ports; hardware runs on performanceClock. Timestamps stay on one timeline because the
 * simulated ports and the runner share this clock. Keep the speed modest (about 20 at most): a browser timer can
 * wait 4 ms, which must stay well inside the scheduler's 200 ms look-ahead once multiplied by the speed.
 */
export class AcceleratedClock implements TimerClock {
  private readonly t0 = performance.now();

  constructor(readonly speed: number) {
    if (!(speed > 0)) throw new RangeError(`AcceleratedClock: speed must be > 0 (got ${speed})`);
  }

  now() {
    return this.t0 + (performance.now() - this.t0) * this.speed;
  }

  at(t: number, fn: () => void): () => void {
    let id: ReturnType<typeof setTimeout>;
    // Timers may fire a fraction of a ms early, which the speed-up turns into whole ms: wait again until `t`.
    const arm = () => {
      const wait = (t - this.now()) / this.speed;
      if (wait <= 0) fn();
      else id = setTimeout(arm, Math.max(1, wait));
    };
    id = setTimeout(arm, Math.max(0, (t - this.now()) / this.speed));
    return () => clearTimeout(id);
  }
}
