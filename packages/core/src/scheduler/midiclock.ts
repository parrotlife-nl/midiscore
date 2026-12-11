/**
 * MIDI clock as a scheduler source: 0xF8 at 24 pulses per quarter, Start / Stop / Continue / Song Position, and
 * tempo changes at a time. Pulse times are exact on the performance.now() timeline; the port adds its own jitter.
 */
import type { MidiOutputPort } from '../midi/types';
import type { EventSource, ScheduledEvent } from './scheduler';

export interface MidiClockOptions {
  bpm: number;
  /** Pulses per quarter note. Default 24 (the MIDI standard). */
  ppq?: number;
  /** Keep sending pulses after Stop, like most hardware sequencers (they keep their clock running). */
  runWhileStopped?: boolean;
}

type Control = { t: number; data: number[]; kind: 'start' | 'stop' | 'continue' | 'spp' | 'run' };

/** Times this close count as equal, so float rounding never moves a pulse to the wrong side of a tempo change or Stop. */
const EPS = 1e-6;

export class MidiClock implements EventSource {
  readonly ppq: number;
  readonly runWhileStopped: boolean;
  done = false;
  /** Whether the transport is running (after Start or Continue, until Stop), as of the events handed over so far. */
  playing = false;
  /** Pulses since song position 0 (Start, or the last Song Position Pointer × 6), as handed over so far. */
  position = 0;
  private controls: Control[] = [];
  private tempos: { at: number; bpm: number }[];
  private nextPulse: number | null = null;
  // Pulses are placed at anchor + n × interval rather than by adding intervals, so long runs do not drift.
  private anchor = { t: 0, n: 0, bpm: 0 };

  constructor(
    private outputs: MidiOutputPort[],
    options: MidiClockOptions,
    private now: () => number,
    private poke: () => void,
  ) {
    if (!(options.bpm > 0)) throw new RangeError(`MidiClock: bpm must be > 0 (got ${options.bpm})`);
    this.ppq = options.ppq ?? 24;
    this.runWhileStopped = !!options.runWhileStopped;
    this.tempos = [{ at: -Infinity, bpm: options.bpm }];
  }

  /** Start (0xFA) at `t`, then pulses from `t`. If pulses already run, Start goes just before the next pulse. */
  start(t = this.now()) {
    this.control({ t, data: [0xfa], kind: 'start' });
  }

  /** Stop (0xFC) at `t`; pulses stop at `t` unless `runWhileStopped`. */
  stop(t = this.now()) {
    this.control({ t, data: [0xfc], kind: 'stop' });
  }

  /** Continue (0xFB) at `t` from the current position. */
  continue(t = this.now()) {
    this.control({ t, data: [0xfb], kind: 'continue' });
  }

  /** Song Position Pointer (0xF2) in sixteenth notes, normally sent while stopped, before Continue. */
  songPosition(sixteenths: number, t = this.now()) {
    const s = Math.max(0, Math.min(0x3fff, Math.round(sixteenths)));
    this.control({ t, data: [0xf2, s & 0x7f, s >> 7], kind: 'spp' });
  }

  /** Pulses from `t` without a transport message (a free-running clock). */
  run(t = this.now()) {
    this.control({ t, data: [], kind: 'run' });
  }

  /**
   * Change tempo from time `at`: pulses after the first pulse at or after `at` use the new interval. Pulses already
   * handed over to the ports (up to the look-ahead) keep their times.
   */
  setTempo(bpm: number, at = this.now()) {
    if (!(bpm > 0)) throw new RangeError(`MidiClock: bpm must be > 0 (got ${bpm})`);
    this.tempos = this.tempos.filter((x) => x.at < at);
    this.tempos.push({ at, bpm });
  }

  /** Tempo in effect at time `t` (default now). */
  bpmAt(t = this.now()): number {
    let bpm = this.tempos[0].bpm;
    for (const x of this.tempos) if (x.at <= t + EPS) bpm = x.bpm;
    return bpm;
  }

  /** End this clock: nothing more is sent (a scheduled Stop is not sent either). */
  dispose() {
    this.done = true;
    this.controls = [];
    this.nextPulse = null;
  }

  pull(before: number): ScheduledEvent[] {
    const out: ScheduledEvent[] = [];
    if (this.done) return out;
    for (;;) {
      const c = this.controls[0];
      const pt = this.nextPulse ?? Infinity;
      // Start and Continue on a running clock wait for the next pulse, so the beat's first pulse follows them.
      if (c && (c.kind === 'start' || c.kind === 'continue') && this.nextPulse !== null && c.t < pt) c.t = pt;
      const ct = c ? c.t : Infinity;
      if (Math.min(ct, pt) >= before) break;
      if (ct <= pt + EPS) {
        this.controls.shift();
        this.apply(c!);
        for (const output of this.outputs) if (c!.data.length) out.push({ t: c!.t, output, data: c!.data });
      } else {
        for (const output of this.outputs) out.push({ t: pt, output, data: [0xf8] });
        if (this.playing) this.position++;
        const bpm = this.bpmAt(pt);
        if (bpm !== this.anchor.bpm) this.anchor = { t: pt, n: 0, bpm };
        this.anchor.n++;
        this.nextPulse = this.anchor.t + (this.anchor.n * 60000) / (bpm * this.ppq);
      }
    }
    return out;
  }

  private apply(c: Control) {
    switch (c.kind) {
      case 'start':
        this.playing = true;
        this.position = 0;
        this.begin(c.t);
        break;
      case 'continue':
        this.playing = true;
        this.begin(c.t);
        break;
      case 'stop':
        this.playing = false;
        if (!this.runWhileStopped) this.nextPulse = null;
        break;
      case 'spp':
        this.position = (c.data[1] | (c.data[2] << 7)) * (this.ppq / 4);
        break;
      case 'run':
        this.begin(c.t);
        break;
    }
  }

  /** Pulses from `t`, unless they already run. */
  private begin(t: number) {
    if (this.nextPulse !== null) return;
    this.nextPulse = t;
    this.anchor = { t, n: 0, bpm: 0 };
  }

  private control(c: Control) {
    if (this.done) return;
    let i = this.controls.length;
    while (i > 0 && this.controls[i - 1].t > c.t) i--;
    this.controls.splice(i, 0, c);
    this.poke();
  }
}
