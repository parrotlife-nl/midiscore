/**
 * Running simulated ports faster than real time (?simspeed=N, Timing §17), and scheduler ticks on any run clock.
 * Local because core has neither: its scheduler ticks come from a worker on real time or from VirtualClock.ticks().
 */
import type { TickSource, TimerClock } from '@miditools/core';

/**
 * Timers on `base` that run in time order even when `base` fires them late: one base timer for the earliest, and
 * when it fires every timer due by then runs, earliest first. Local because core's SimulatedOutput puts each message
 * on its own timer: late timers that fire out of order hand messages to the device out of order (a loopback then
 * returns clock pulses as drops and extras). Remove once core's SimulatedOutput delivers in order itself.
 */
export function inOrder(base: TimerClock): TimerClock {
  /** Sorted by time; timers at the same time in the order they were set. */
  const timers: { t: number; fn: () => void; cancelled: boolean }[] = [];
  let armed: { t: number; cancel: () => void } | null = null;
  const arm = () => {
    while (timers.length && timers[0]!.cancelled) timers.shift();
    const t = timers.length ? timers[0]!.t : Infinity;
    if (armed && armed.t === t) return;
    armed?.cancel();
    armed = null;
    if (t !== Infinity) armed = { t, cancel: base.at(t, run) };
  };
  const run = () => {
    armed = null;
    const now = base.now();
    while (timers.length && timers[0]!.t <= now) {
      const timer = timers.shift()!;
      if (!timer.cancelled) timer.fn();
    }
    arm();
  };
  return {
    now: () => base.now(),
    at(t, fn) {
      const timer = { t, fn, cancelled: false };
      // Searched from the end: most timers are set for later than all others.
      let i = timers.length;
      while (i > 0 && timers[i - 1]!.t > t) i--;
      timers.splice(i, 0, timer);
      arm();
      return () => {
        timer.cancelled = true;
      };
    },
  };
}

/**
 * Real time sped up: now = t0 + (performance.now() − t0) × speed, so a 2-minute simulated run takes 2 / speed
 * minutes. Only for simulated ports; hardware runs on performanceClock. Timestamps stay on one timeline because the
 * simulated ports and the runner share this clock. Its timers run in time order (inOrder), however late the browser
 * fires them.
 */
export class AcceleratedClock implements TimerClock {
  private readonly t0 = performance.now();
  private readonly ordered = inOrder({ now: () => this.now(), at: (t, fn) => this.timer(t, fn) });

  constructor(readonly speed: number) {
    if (!(speed > 0)) throw new RangeError(`AcceleratedClock: speed must be > 0 (got ${speed})`);
  }

  now() {
    return this.t0 + (performance.now() - this.t0) * this.speed;
  }

  at(t: number, fn: () => void): () => void {
    return this.ordered.at(t, fn);
  }

  private timer(t: number, fn: () => void): () => void {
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

/** Scheduler ticks on `clock`'s own timers, so the scheduler refills on the run's timeline (virtual or accelerated). */
export function clockTicks(clock: TimerClock): TickSource {
  let cancel: (() => void) | null = null;
  const halt = () => {
    cancel?.();
    cancel = null;
  };
  return {
    start(intervalMs, onTick) {
      halt();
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
