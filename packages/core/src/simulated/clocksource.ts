/**
 * A simulated device sending MIDI clock (Timing §6.1, §17 cases): tempo error, phase jitter, warm-up drift, dropped
 * and extra pulses, all seeded so a run is repeatable.
 */
import { simulatedId, SimulatedInput, type SimulatedPortOptions } from './port';
import { eventRandom, sampler, seededRandom, type Distribution, type Random } from './random';

export interface ClockSourceOptions extends SimulatedPortOptions {
  bpm: number;
  seed?: number;
  /**
   * Tempo error in parts per million; positive = slow (pulses too far apart), as tempoAccuracy reports it.
   * -2000 is a clock 0.2 % fast.
   */
  tempoErrorPpm?: number;
  /** Phase jitter added to each pulse time (not accumulated), ms. Default none. */
  jitter?: Distribution;
  /** Change of the tempo error per minute since Start, ppm (warm-up drift). */
  driftPpmPerMinute?: number;
  /** Pulses that are not sent: each with this probability, and/or these pulse numbers (0 = the first after Start). */
  drop?: { probability?: number; pulses?: number[] };
  /**
   * A spurious pulse halfway between pulse k and k + 1: after each pulse with this probability, and/or after these
   * pulse numbers. Extras have no pulse number of their own, so `idealTimes` keeps counting the real pulses.
   */
  extra?: { probability?: number; pulses?: number[] };
  /**
   * Run by itself like a device whose clock is simply on: Start this many ms after the first listener arrives,
   * quiet once the last one leaves. A tool written for hardware never calls start(). Default: start() only.
   */
  autoStartMs?: number;
}

export class SimulatedClockSource extends SimulatedInput {
  /** Ideal (jitter-free) time of every pulse sent or dropped since Start, by pulse number. */
  readonly idealTimes: number[] = [];
  /** Pulse numbers that were dropped. */
  readonly dropped: number[] = [];
  /** Pulse numbers followed by an extra pulse. */
  readonly extras: number[] = [];
  private readonly nominalMs: number;
  private readonly drawJitter: () => number;
  private readonly eventRng: Random;
  private readonly dropSet: Set<number>;
  private readonly extraSet: Set<number>;
  private gen = 0;
  private t0 = 0;
  private lastSent = -Infinity;

  constructor(readonly options: ClockSourceOptions) {
    super({ ...options, id: options.id ?? simulatedId('clock'), name: options.name ?? 'Clock source (simulated)' });
    if (!(options.bpm > 0)) throw new RangeError(`clock source: bpm must be > 0 (got ${options.bpm})`);
    this.nominalMs = 60000 / (options.bpm * 24);
    this.drawJitter = sampler(options.jitter ?? 0, seededRandom(options.seed ?? 1));
    this.eventRng = eventRandom(options.seed ?? 1);
    this.dropSet = new Set(options.drop?.pulses ?? []);
    this.extraSet = new Set(options.extra?.pulses ?? []);
    if (options.autoStartMs !== undefined && !(options.autoStartMs >= 0)) throw new RangeError(`clock source: autoStartMs must be >= 0 (got ${options.autoStartMs})`);
  }

  /** Start (0xFA) at `t`, the first pulse at `t`. */
  start(t = this.clock.now()) {
    const gen = ++this.gen;
    this.dropQueued();
    this.idealTimes.length = 0;
    this.dropped.length = 0;
    this.extras.length = 0;
    this.t0 = t;
    this.lastSent = t;
    this.emitAt(t, [0xfa]);
    this.next(gen, 0, t);
  }

  /** Pulses end now; Stop (0xFC) follows at `t` (default now). */
  stop(t = this.clock.now()) {
    ++this.gen;
    this.dropQueued((d) => d[0] !== 0xf8);
    this.emitAt(Math.max(t, this.lastSent), [0xfc]);
  }

  protected active() {
    if (this.options.autoStartMs !== undefined) this.start(this.clock.now() + this.options.autoStartMs);
  }

  protected idle() {
    ++this.gen;
    this.dropQueued();
  }

  /** Interval after a pulse at `ideal`: nominal, stretched by the tempo error in effect then. */
  private interval(ideal: number) {
    const minutes = (ideal - this.t0) / 60000;
    const ppm = (this.options.tempoErrorPpm ?? 0) + (this.options.driftPpmPerMinute ?? 0) * minutes;
    return this.nominalMs * (1 + ppm / 1e6);
  }

  /** Queue pulse `k` (ideal time `ideal`), and the one after it once it is delivered. */
  private next(gen: number, k: number, ideal: number) {
    if (gen !== this.gen) return;
    this.idealTimes[k] = ideal;
    const step = this.interval(ideal);
    const nextIdeal = ideal + step;
    // Draw the jitter and both coins for every pulse, so switching drops or extras on shifts neither the jitter
    // (its own stream) nor the other fault's coins.
    const jitter = this.drawJitter();
    const dropCoin = this.eventRng.next();
    const extraCoin = this.eventRng.next();
    const drop = this.dropSet.has(k) || dropCoin < (this.options.drop?.probability ?? 0);
    const extra = this.extraSet.has(k) || extraCoin < (this.options.extra?.probability ?? 0);
    const queueNext = () => this.next(gen, k + 1, nextIdeal);
    const afterPulse = !extra
      ? queueNext
      : () => {
          this.extras.push(k);
          const te = Math.max(ideal + step / 2, this.lastSent);
          this.lastSent = te;
          this.emitAt(te, [0xf8], queueNext);
        };
    if (drop) {
      this.dropped.push(k);
      // Nothing to deliver: wake at the dropped pulse's time to go on from there.
      this.clock.at(ideal, () => gen === this.gen && afterPulse());
      return;
    }
    // A device sends its pulses in order, so jitter never swaps two of them.
    const t = Math.max(ideal + jitter, this.lastSent);
    this.lastSent = t;
    this.emitAt(t, [0xf8], afterPulse);
  }
}

export const createClockSource = (options: ClockSourceOptions) => new SimulatedClockSource(options);
