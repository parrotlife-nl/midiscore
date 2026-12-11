/**
 * Where a moment falls in the music: the beat position of a timestamp, from MIDI clock or from an estimated tempo.
 * A TimeMap counts quarter notes from bar 1 beat 1; a MeterMap counts the meter's beats (eighths in 7/8) on top of
 * it. Every metric that needs a grid goes through one.
 */
import { PULSES_PER_QUARTER } from '@miditools/core';

export interface TimeMap {
  /** Changes whenever positions of earlier moments would change, so derived results must be rebuilt. */
  key: string;
  source: 'clock' | 'estimate' | 'none';
  beat(t: number): number;
  time(beat: number): number;
  /** Local length of a beat in ms around t. */
  beatMs(t: number): number;
}

/** A TimeMap in the meter's beats. */
export interface MeterMap extends TimeMap {
  beatsPerBar: number;
  /** Quarter notes per counted beat (1/2 in x/8). */
  quarters: number;
}

const DEFAULT_PULSE_MS = 60000 / (120 * PULSES_PER_QUARTER);
/** Pulses the local fit uses: one beat, enough to smooth jitter, short enough to follow a tempo ramp. */
const FIT_PULSES = PULSES_PER_QUARTER;

interface Segment {
  /** Beat position of this segment's pulse 0. */
  base: number;
  /** Pulse times while running. */
  pulses: number[];
}

/** One port's MIDI clock: transport state and the pulses received while running. */
export class ClockTrack {
  readonly segments: Segment[] = [];
  /** Every pulse time from this port, running or not (tempo and jitter use these). */
  readonly allPulses: number[] = [];
  running = false;
  /** Bar length in quarters, so a new Start begins on a bar line of the current meter. */
  barBeats = 4;
  /** Pulse count of the latest segment at Stop, for Continue. */
  private stoppedAt: number | null = null;
  private spp: number | null = null;
  private armed: 'start' | 'continue' | null = null;

  start(): void {
    this.armed = 'start';
    this.running = true;
  }
  continue(): void {
    this.armed = 'continue';
    this.running = true;
  }
  stop(): void {
    const seg = this.segments[this.segments.length - 1];
    if (seg && this.running) this.stoppedAt = seg.base + seg.pulses.length / PULSES_PER_QUARTER;
    this.running = false;
    this.armed = null;
  }
  songPosition(sixteenths: number): void {
    this.spp = sixteenths;
  }

  pulse(t: number): void {
    this.allPulses.push(t);
    if (this.armed) {
      this.segments.push({ base: this.nextBase(this.armed), pulses: [] });
      this.armed = null;
      this.spp = null;
    } else if (!this.segments.length) {
      // Joined a running sequence without Start: the first pulse heard is taken as bar 1 beat 1.
      this.segments.push({ base: 0, pulses: [] });
      this.running = true;
    }
    if (this.running) this.segments[this.segments.length - 1].pulses.push(t);
  }

  private nextBase(kind: 'start' | 'continue'): number {
    const last = this.segments[this.segments.length - 1];
    if (!last) return kind === 'continue' && this.spp !== null ? this.spp / 4 : 0;
    const end = this.stoppedAt ?? last.base + last.pulses.length / PULSES_PER_QUARTER;
    if (kind === 'continue') return this.spp !== null ? Math.max(end, this.spp / 4) : end;
    // A new Start keeps bar numbers rising: the song starts again at the next whole bar.
    return Math.ceil(end / this.barBeats + 1e-9) * this.barBeats;
  }

  /** Usable as a grid once one segment has two pulses. */
  get ready(): boolean {
    return this.segments.some((s) => s.pulses.length >= 2);
  }
}

/** Least-squares line time = a + b·i through pulses lo..hi. */
function fit(p: number[], lo: number, hi: number): { a: number; b: number } {
  const n = hi - lo + 1;
  if (n < 2) return { a: p[lo] - lo * DEFAULT_PULSE_MS, b: DEFAULT_PULSE_MS };
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let i = lo; i <= hi; i++) {
    sx += i;
    sy += p[i];
    sxx += i * i;
    sxy += i * p[i];
  }
  const b = (n * sxy - sx * sy) / (n * sxx - sx * sx);
  return { a: (sy - b * sx) / n, b };
}

/** Index of the last element ≤ t, or -1. */
export function lastAtOrBefore(arr: ArrayLike<number>, t: number, hi = arr.length - 1): number {
  let lo = 0;
  let res = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] <= t) {
      res = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return res;
}

export function clockMap(track: ClockTrack, port: string): TimeMap {
  const segs = track.segments.filter((s) => s.pulses.length >= 2);
  const segFor = (t: number) => {
    let s = segs[0];
    for (const x of segs) if (x.pulses[0] <= t) s = x;
    return s;
  };
  // Only pulses at or before t: a note is placed the same way live (future pulses unknown) and from a file.
  const local = (s: Segment, t: number) => {
    const k = Math.max(1, lastAtOrBefore(s.pulses, t));
    return fit(s.pulses, Math.max(0, k - FIT_PULSES + 1), k);
  };
  return {
    key: `clock:${port}:${segs.length ? segs[0].pulses[0] : 0}`,
    source: 'clock',
    beat(t) {
      const s = segFor(t);
      const { a, b } = local(s, t);
      return s.base + (t - a) / b / PULSES_PER_QUARTER;
    },
    time(beat) {
      let s = segs[0];
      for (const x of segs) if (x.base <= beat) s = x;
      const p = (beat - s.base) * PULSES_PER_QUARTER;
      const i = Math.floor(p);
      if (i >= 0 && i + 1 < s.pulses.length) return s.pulses[i] + (p - i) * (s.pulses[i + 1] - s.pulses[i]);
      const k = Math.min(Math.max(i, 1), s.pulses.length - 1);
      const { a, b } = fit(s.pulses, Math.max(0, k - FIT_PULSES + 1), k);
      return a + b * p;
    },
    beatMs(t) {
      return local(segFor(t), t).b * PULSES_PER_QUARTER;
    },
  };
}

export function linearMap(originMs: number, beatMs: number, source: 'estimate' | 'none', key: string): TimeMap {
  return {
    key,
    source,
    beat: (t) => (t - originMs) / beatMs,
    time: (beat) => originMs + beat * beatMs,
    beatMs: () => beatMs,
  };
}

/** The quarter-note map counted in beats of `quarters` quarter notes, `beatsPerBar` to the bar. */
export function meterMap(base: TimeMap, beatsPerBar: number, quarters: number, meterKey: string): MeterMap {
  return {
    key: `${base.key}|${meterKey}`,
    source: base.source,
    beatsPerBar,
    quarters,
    beat: (t) => base.beat(t) / quarters,
    time: (beat) => base.time(beat * quarters),
    beatMs: (t) => base.beatMs(t) * quarters,
  };
}
