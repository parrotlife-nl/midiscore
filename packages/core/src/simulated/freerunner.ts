/**
 * A simulated device on its own internal clock (Timing §6.4, free-run variant): it takes no clock input and plays a
 * note every beat at its configured tempo, off by its crystal's error. Two of them drift apart by the difference of
 * their errors: 25 ppm at 120 BPM is 1.5 ms per minute.
 */
import { simulatedId, SimulatedInput, type SimulatedPortOptions } from './port';
import { sampler, seededRandom, type Distribution } from './random';

export interface FreeRunnerOptions extends SimulatedPortOptions {
  bpm: number;
  /** Error of the internal clock, ppm; positive = slow (beats too far apart), as tempoAccuracy reports it. */
  tempoErrorPpm?: number;
  /** Added to each note time (not accumulated), ms. Default none. */
  jitter?: Distribution;
  /** Start by itself at this time (at once if it has passed) when the first listener arrives. Default: wait for start(). */
  startAt?: number;
  /** Default channel 10 (index 9), note 37, velocity 100, gate 20 ms. */
  channel?: number;
  note?: number;
  velocity?: number;
  gateMs?: number;
  seed?: number;
}

export class SimulatedFreeRunner extends SimulatedInput {
  /** Ideal (jitter-free) time of every beat since start(), by beat number. */
  readonly idealTimes: number[] = [];
  /** Length of one beat on the internal clock, ms. */
  readonly beatMs: number;
  private readonly drawJitter: () => number;
  private gen = 0;
  private lastOn = -Infinity;

  constructor(readonly options: FreeRunnerOptions) {
    super({ ...options, id: options.id ?? simulatedId('freerun'), name: options.name ?? 'Free-running device (simulated)' });
    if (!(options.bpm > 0)) throw new RangeError(`free runner: bpm must be > 0 (got ${options.bpm})`);
    this.beatMs = (60000 / options.bpm) * (1 + (options.tempoErrorPpm ?? 0) / 1e6);
    this.drawJitter = sampler(options.jitter ?? 0, seededRandom(options.seed ?? 1));
  }

  /** First note at `t` (the first beat), then one every beat. */
  start(t = this.clock.now()) {
    const gen = ++this.gen;
    this.dropQueued();
    this.idealTimes.length = 0;
    this.lastOn = -Infinity;
    this.beat(gen, 0, t);
  }

  /** No more notes; a note already sounding still ends. */
  stop() {
    ++this.gen;
    this.dropQueued((d) => (d[0] & 0xf0) === 0x80);
  }

  protected active() {
    if (this.options.startAt !== undefined) this.start(Math.max(this.options.startAt, this.clock.now()));
  }

  protected idle() {
    ++this.gen;
    this.dropQueued();
  }

  /** Queue beat `k`, and the next one once its note is delivered. */
  private beat(gen: number, k: number, t0: number) {
    if (gen !== this.gen) return;
    const o = this.options;
    const ch = (o.channel ?? 9) & 15;
    const note = o.note ?? 37;
    const ideal = t0 + k * this.beatMs;
    this.idealTimes[k] = ideal;
    // Notes leave in order, so jitter never swaps two of them.
    const on = Math.max(ideal + this.drawJitter(), this.lastOn);
    this.lastOn = on;
    this.emitAt(on, [0x90 | ch, note, o.velocity ?? 100], () => this.beat(gen, k + 1, t0));
    this.emitAt(on + (o.gateMs ?? 20), [0x80 | ch, note, 0]);
  }
}

export const createFreeRunner = (options: FreeRunnerOptions) => new SimulatedFreeRunner(options);
