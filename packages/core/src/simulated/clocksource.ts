/**
 * A simulated device sending MIDI clock (Timing §6.1 cases): tempo error, phase jitter, warm-up drift and dropped
 * pulses, all seeded so a run is repeatable.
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
}

export class SimulatedClockSource extends SimulatedInput {
  /** Ideal (jitter-free) time of every pulse sent or dropped since Start, by pulse number. */
  readonly idealTimes: number[] = [];
  /** Pulse numbers that were dropped. */
  readonly dropped: number[] = [];
  private readonly nominalMs: number;
  private readonly drawJitter: () => number;
  private readonly dropRng: Random;
  private readonly rng: Random;
  private readonly dropSet: Set<number>;
  private gen = 0;
  private t0 = 0;
  private lastSent = -Infinity;

  constructor(readonly options: ClockSourceOptions) {
    super({ id: options.id ?? simulatedId('clock'), name: options.name ?? 'Clock source (simulated)', clock: options.clock });
    if (!(options.bpm > 0)) throw new RangeError(`clock source: bpm must be > 0 (got ${options.bpm})`);
    this.nominalMs = 60000 / (options.bpm * 24);
    this.rng = seededRandom(options.seed ?? 1);
    this.drawJitter = sampler(options.jitter ?? 0, this.rng);
    this.dropRng = eventRandom(options.seed ?? 1);
    this.dropSet = new Set(options.drop?.pulses ?? []);
  }

  /** Start (0xFA) at `t`, the first pulse at `t`. */
  start(t = this.clock.now()) {
    const gen = ++this.gen;
    this.dropQueued();
    this.idealTimes.length = 0;
    this.dropped.length = 0;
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
    const nextIdeal = ideal + this.interval(ideal);
    const p = this.options.drop?.probability ?? 0;
    // Draw jitter for every pulse, dropped or not, so the drop settings do not shift the jitter sequence
    // (drops have their own random stream for the same reason).
    const jitter = this.drawJitter();
    if (this.dropSet.has(k) || (p > 0 && this.dropRng.next() < p)) {
      this.dropped.push(k);
      // Nothing to deliver: wake at the dropped pulse's time to queue the next one.
      this.clock.at(ideal, () => this.next(gen, k + 1, nextIdeal));
      return;
    }
    // A device sends its pulses in order, so jitter never swaps two of them.
    const t = Math.max(ideal + jitter, this.lastSent);
    this.lastSent = t;
    this.emitAt(t, [0xf8], () => this.next(gen, k + 1, nextIdeal));
  }
}

export const createClockSource = (options: ClockSourceOptions) => new SimulatedClockSource(options);
