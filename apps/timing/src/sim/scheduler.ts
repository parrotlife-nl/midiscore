/**
 * A minimal stand-in for core's scheduler (Core spec §4.2) until it lands: events sit at absolute times on the
 * performance.now() timeline and whatever falls within the look-ahead (200 ms) is handed to the output port early,
 * with its timestamp, so the port sends it on time even when the page is busy.
 *
 * The refill tick runs on the TimerClock (setTimeout on real time). Main-thread timers are throttled in hidden tabs;
 * refilling from a Worker is core's job and comes with its scheduler, which replaces this file.
 */
import { performanceClock } from './clock';
import { TimeQueue } from './queue';
import type { MidiOutputPort, TimerClock } from './types';

export interface SchedulerOptions {
  /** Default performanceClock; tests pass a VirtualClock, the simulated rig may use an AcceleratedClock. */
  clock?: TimerClock;
  /** How far ahead events are handed over, ms. Default 200. */
  lookAheadMs?: number;
  /** Refill interval, ms. Default 25. */
  intervalMs?: number;
}

export interface ScheduleHandle {
  cancel(): void;
}

export interface MidiClockOptions {
  bpm: number;
}

export interface MidiClockHandle {
  /** Scheduled send time of every pulse handed to the port so far, in order. */
  readonly pulses: number[];
  /** Start / Stop / Continue as handed to the port, with their scheduled times. */
  readonly transport: { t: number; type: 'start' | 'stop' | 'continue' }[];
  /** Start (0xFA) at `t` (default now), then pulses from `t`. */
  start(t?: number): void;
  /** Stop (0xFC) at `t` (default now); no pulses after it. */
  stop(t?: number): void;
  /** Change tempo from time `at`: pulses from the first pulse after `at` use the new interval. */
  setTempo(bpm: number, at?: number): void;
  /** Tempo in effect at time `t`. */
  bpmAt(t: number): number;
  /** Send nothing more from this clock. */
  dispose(): void;
}

type Entry =
  | { kind: 'midi'; output: MidiOutputPort; data: number[]; cancelled: boolean }
  | { kind: 'call'; fn: (t: number) => void; cancelled: boolean };

const PPQ = 24;
const EPS = 1e-6;

class ClockSource implements MidiClockHandle {
  readonly pulses: number[] = [];
  readonly transport: { t: number; type: 'start' | 'stop' | 'continue' }[] = [];
  private controls: { t: number; type: 'start' | 'stop' | 'continue' }[] = [];
  private tempos: { at: number; bpm: number }[];
  private nextPulse: number | null = null;
  // Pulses sit at anchor + n × interval rather than accumulating intervals, so long runs do not drift.
  private anchor = { t: 0, n: 0, bpm: 0 };
  done = false;

  constructor(
    private outputs: MidiOutputPort[],
    options: MidiClockOptions,
    private now: () => number,
    private poke: () => void,
  ) {
    if (!(options.bpm > 0)) throw new RangeError(`midiClock: bpm must be > 0 (got ${options.bpm})`);
    this.tempos = [{ at: -Infinity, bpm: options.bpm }];
  }

  start(t = this.now()) {
    this.control(t, 'start');
  }
  stop(t = this.now()) {
    this.control(t, 'stop');
  }
  setTempo(bpm: number, at = this.now()) {
    if (!(bpm > 0)) throw new RangeError(`midiClock: bpm must be > 0 (got ${bpm})`);
    this.tempos = this.tempos.filter((x) => x.at < at);
    this.tempos.push({ at, bpm });
  }
  bpmAt(t: number) {
    let bpm = this.tempos[0]!.bpm;
    for (const x of this.tempos) if (x.at <= t + EPS) bpm = x.bpm;
    return bpm;
  }
  dispose() {
    this.done = true;
    this.controls = [];
    this.nextPulse = null;
  }

  /** Every event before `before`, in time order. */
  pull(before: number, out: { t: number; output: MidiOutputPort; data: number[] }[]) {
    if (this.done) return;
    for (;;) {
      const c = this.controls[0];
      const pt = this.nextPulse ?? Infinity;
      const ct = c ? c.t : Infinity;
      if (Math.min(ct, pt) >= before) break;
      if (c && ct <= pt + EPS) {
        this.controls.shift();
        this.transport.push(c);
        if (c.type === 'stop') this.nextPulse = null;
        else if (this.nextPulse === null) {
          this.nextPulse = c.t;
          this.anchor = { t: c.t, n: 0, bpm: 0 };
        }
        const byte = c.type === 'start' ? 0xfa : c.type === 'stop' ? 0xfc : 0xfb;
        for (const output of this.outputs) out.push({ t: c.t, output, data: [byte] });
      } else {
        this.pulses.push(pt);
        for (const output of this.outputs) out.push({ t: pt, output, data: [0xf8] });
        const bpm = this.bpmAt(pt);
        if (bpm !== this.anchor.bpm) this.anchor = { t: pt, n: 0, bpm };
        this.anchor.n++;
        this.nextPulse = this.anchor.t + (this.anchor.n * 60000) / (bpm * PPQ);
      }
    }
  }

  private control(t: number, type: 'start' | 'stop' | 'continue') {
    if (this.done) return;
    let i = this.controls.length;
    while (i > 0 && this.controls[i - 1]!.t > t) i--;
    this.controls.splice(i, 0, { t, type });
    this.poke();
  }
}

export class Scheduler {
  readonly clock: TimerClock;
  readonly lookAheadMs: number;
  readonly intervalMs: number;
  /** Events handed over after their time. */
  late = 0;
  private queue = new TimeQueue<Entry>();
  private clocks: ClockSource[] = [];
  private cancelTick: (() => void) | null = null;
  private disposed = false;

  constructor(options: SchedulerOptions = {}) {
    this.clock = options.clock ?? performanceClock;
    this.lookAheadMs = options.lookAheadMs ?? 200;
    this.intervalMs = options.intervalMs ?? 25;
    const loop = () => {
      if (this.disposed) return;
      this.cancelTick = this.clock.at(this.clock.now() + this.intervalMs, loop);
      this.refill();
    };
    this.cancelTick = this.clock.at(this.clock.now() + this.intervalMs, loop);
  }

  /** Send `data` on `output` at time `t`. */
  send(output: MidiOutputPort, data: ArrayLike<number>, t: number): ScheduleHandle {
    const entry: Entry = { kind: 'midi', output, data: Array.from(data), cancelled: false };
    return this.push(t, entry);
  }

  /** Run `fn(t)` up to the look-ahead before `t`. */
  at(t: number, fn: (t: number) => void): ScheduleHandle {
    return this.push(t, { kind: 'call', fn, cancelled: false });
  }

  /** A MIDI clock (24 pulses per quarter) on `output`; nothing is sent until start(). */
  midiClock(output: MidiOutputPort | MidiOutputPort[], options: MidiClockOptions): MidiClockHandle {
    const c = new ClockSource(Array.isArray(output) ? output : [output], options, () => this.clock.now(), () => this.refill());
    this.clocks.push(c);
    return c;
  }

  /** Stop refilling; events not yet handed over are dropped. Ports keep what they already hold. */
  dispose() {
    this.disposed = true;
    this.cancelTick?.();
    this.queue.clear();
    for (const c of this.clocks) c.dispose();
    this.clocks = [];
  }

  private push(t: number, entry: Entry): ScheduleHandle {
    this.queue.push(t, entry);
    if (t < this.clock.now() + this.lookAheadMs) this.refill();
    return {
      cancel: () => {
        entry.cancelled = true;
      },
    };
  }

  private refilling = false;
  private again = false;

  private refill() {
    if (this.disposed) return;
    // A callback that schedules more events asks for a refill while one runs: do another pass after it instead of
    // handing events over out of order.
    if (this.refilling) {
      this.again = true;
      return;
    }
    this.refilling = true;
    try {
      do {
        this.again = false;
        this.pass();
      } while (this.again && !this.disposed);
    } finally {
      this.refilling = false;
    }
  }

  private pass() {
    const now = this.clock.now();
    const horizon = now + this.lookAheadMs;
    const due: { t: number; seq: number; run: () => void }[] = [];
    let seq = 0;
    const midi: { t: number; output: MidiOutputPort; data: number[] }[] = [];
    for (const c of this.clocks) c.pull(horizon, midi);
    this.clocks = this.clocks.filter((c) => !c.done);
    for (const m of midi) due.push({ t: m.t, seq: seq++, run: () => this.handOver(m.output, m.data, m.t, now) });
    while (this.queue.peekTime() < horizon) {
      const { t, item } = this.queue.pop()!;
      if (item.cancelled) continue;
      if (item.kind === 'midi') due.push({ t, seq: seq++, run: () => this.handOver(item.output, item.data, t, now) });
      else due.push({ t, seq: seq++, run: () => item.fn(t) });
    }
    due.sort((a, b) => a.t - b.t || a.seq - b.seq);
    for (const d of due) d.run();
  }

  /**
   * Always hands over the scheduled time: Web MIDI sends a past timestamp at once, and a simulated port then stamps
   * the message with its scheduled time, so a late refill (an accelerated clock behind a throttled timer) never
   * leaks into simulated timing.
   */
  private handOver(output: MidiOutputPort, data: number[], t: number, now: number) {
    if (t < now) this.late++;
    output.send(data, t);
  }
}
