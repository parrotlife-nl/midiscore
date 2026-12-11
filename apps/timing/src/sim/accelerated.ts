/**
 * Running simulated ports faster than real time (?simspeed=N, Timing §17). Local because only Timing's UI needs it.
 */
import type { TimerClock } from '@miditools/core';

/**
 * Real time sped up: now = t0 + (performance.now() − t0) × speed, so a 2-minute simulated run takes 2 / speed
 * minutes. Only for simulated ports; hardware runs on performanceClock. Timestamps stay on one timeline because the
 * simulated ports and the runner share this clock. Timers the browser fires late are fine: core's simulated ports
 * deliver in time order with their scheduled timestamps.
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
