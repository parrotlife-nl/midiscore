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

/** One stretch of a single meter, from a downbeat (in quarter notes) to the next stretch. */
export interface MeterSegment {
  fromQuarter: number;
  /** Beats per bar. */
  count: number;
  /** Quarter notes per counted beat (1/2 in x/8). */
  quarters: number;
}

/**
 * A TimeMap in the meter's beats, piecewise when the meter changes: beats and bars count on across the changes
 * (a bar cut short by a change is a bar), so earlier bars keep their numbers.
 */
export interface MeterMap extends TimeMap {
  /** The quarter-note map underneath. */
  base: TimeMap;
  /** Bar (0-based) of a beat position. */
  bar(beat: number): number;
  /** Beat position of a bar's downbeat. */
  barStart(bar: number): number;
  /** Beats in a full bar of this bar's meter. */
  barBeats(bar: number): number;
  /** Quarter notes per counted beat in this bar. */
  quarters(bar: number): number;
  /** Bar index plus the share of that bar played at a beat position. */
  barPos(beat: number): number;
  /** Quarter note of the first bar line at or after a quarter note. */
  nextBarLine(quarter: number): number;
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
  /** Next bar line (in quarters) at or after a quarter note, so a new Start begins on a bar line of the meter. */
  barLine: (quarter: number) => number = (q) => Math.ceil(q / 4 - 1e-9) * 4;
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
    return this.barLine(end + 1e-6);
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

interface Seg extends MeterSegment {
  beat0: number;
  bar0: number;
}

/** The quarter-note map counted in the meters' beats; `segments` start with one at quarter 0, in order. */
export function meterMap(base: TimeMap, segments: MeterSegment[], meterKey: string): MeterMap {
  const segs: Seg[] = [];
  for (const m of segments) {
    const prev = segs[segs.length - 1];
    if (!prev) {
      segs.push({ ...m, beat0: 0, bar0: 0 });
      continue;
    }
    // The last beat and bar before a change may be cut short: they still count as one.
    const beat0 = prev.beat0 + Math.ceil((m.fromQuarter - prev.fromQuarter) / prev.quarters - 1e-6);
    segs.push({ ...m, beat0, bar0: prev.bar0 + Math.ceil((beat0 - prev.beat0) / prev.count - 1e-6) });
  }
  const byQuarter = (q: number) => {
    let s = segs[0];
    for (const x of segs) if (x.fromQuarter <= q + 1e-9) s = x;
    return s;
  };
  const byBeat = (b: number) => {
    let s = segs[0];
    for (const x of segs) if (x.beat0 <= b + 1e-9) s = x;
    return s;
  };
  const byBar = (bar: number) => {
    let s = segs[0];
    for (const x of segs) if (x.bar0 <= bar) s = x;
    return s;
  };
  const bar = (b: number) => {
    const s = byBeat(b);
    return s.bar0 + Math.floor((b - s.beat0) / s.count + 1e-9);
  };
  const barStart = (n: number) => {
    const s = byBar(n);
    return s.beat0 + (n - s.bar0) * s.count;
  };
  return {
    key: `${base.key}|${meterKey}`,
    source: base.source,
    base,
    beat(t) {
      const q = base.beat(t);
      const s = byQuarter(q);
      return s.beat0 + (q - s.fromQuarter) / s.quarters;
    },
    time(b) {
      const s = byBeat(b);
      const next = segs[segs.indexOf(s) + 1];
      const q = s.fromQuarter + (b - s.beat0) * s.quarters;
      return base.time(next ? Math.min(q, next.fromQuarter) : q);
    },
    beatMs: (t) => base.beatMs(t) * byQuarter(base.beat(t)).quarters,
    bar,
    barStart,
    barBeats: (n) => byBar(n).count,
    quarters: (n) => byBar(n).quarters,
    barPos(b) {
      const n = bar(b);
      return n + (b - barStart(n)) / byBar(n).count;
    },
    nextBarLine(q) {
      const s = byQuarter(q);
      const len = s.count * s.quarters;
      return s.fromQuarter + Math.ceil((q - s.fromQuarter) / len - 1e-9) * len;
    },
  };
}
