/**
 * Metronome and count-in (Core spec §4.6): a click on every beat, accent on beat 1, scheduled on the shared
 * scheduler. The caller makes the sound (the built-in synth, or a MIDI note), so this stays testable without audio.
 */
import { PPQ } from '../model/fraction';
import { beatsOf } from '../model/music';
import type { Scheduler, ScheduleHandle } from '../scheduler/scheduler';

/** Play one click at `t` (performance.now() ms, up to the scheduler's look-ahead from now). */
export type ClickFn = (t: number, accent: boolean) => void;

export interface MetronomePlan {
  /** Time of bar 1, beat 1, ms on the performance.now() timeline. */
  origin: number;
  bpm: number;
  meter: { count: number; unit: number };
  /** Bars of count-in before `origin` (0, 1 or 2). The count-in always clicks, whatever `enabled` says. */
  countInBars?: number;
}

/** Length of one metronome beat in ms. */
export function beatMs(bpm: number, meter: { count: number; unit: number }): number {
  return (beatsOf(meter).len / PPQ) * (60000 / bpm);
}

export class Metronome {
  /** Whether beats after the count-in click; can change while running. */
  enabled = false;
  /** A click this late is skipped rather than played out of time, ms. */
  maxLateMs = 15;
  private handle: ScheduleHandle | null = null;

  constructor(
    private scheduler: Scheduler,
    private click: ClickFn,
  ) {}

  /** Count-in, then a click on every beat from `origin` until stopped. Replaces a running plan. */
  start(plan: MetronomePlan) {
    this.stop();
    const { beats } = beatsOf(plan.meter);
    const len = beatMs(plan.bpm, plan.meter);
    const countIn = Math.max(0, Math.round(plan.countInBars ?? 0)) * beats;
    this.handle = this.scheduler.pattern({
      start: plan.origin - countIn * len,
      intervalMs: len,
      events: (i, t) => [
        {
          t,
          call: (at) => {
            if (i >= countIn && !this.enabled) return;
            if (this.scheduler.now() - at > this.maxLateMs) return;
            this.click(at, i % beats === 0);
          },
        },
      ],
    });
  }

  stop() {
    this.handle?.cancel();
    this.handle = null;
  }

  get running() {
    return this.handle !== null;
  }
}
