/**
 * Layout and timing for the editable piano roll: lanes per track and channel, bars from the meter map, grid
 * steps, note and drum names. No DOM here, so it can be tested and lifted into `packages/ui` as is.
 */
import type { MeterPoint, Note } from '../../notes';

export const HEADER_H = 18;
export const ROW_H = 8;
export const DRUM_ROW_H = 16;

export interface Lane {
  track: number;
  /** MIDI channel 0–15. */
  ch: number;
  name: string;
  drum: boolean;
  /** Pitch of each row, top row first. */
  rows: number[];
  rowOf: Map<number, number>;
  rowH: number;
  /** Top of the lane (its header) in content pixels, from the top of the lane area. */
  y: number;
  height: number;
  /** The lane's notes in start order. */
  notes: Note[];
  /** Longest note, so a visible-range search can start early enough. */
  maxLen: number;
}

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
/** Note name with octave, middle C (60) = C4. */
export const noteName = (p: number): string => `${NAMES[p % 12]}${Math.floor(p / 12) - 1}`;
export const isBlackKey = (p: number): boolean => [1, 3, 6, 8, 10].includes(p % 12);

/** General MIDI percussion names (notes 35–81). */
const GM_DRUMS: Record<number, string> = {
  35: 'Acoustic Bass Drum', 36: 'Bass Drum 1', 37: 'Side Stick', 38: 'Acoustic Snare', 39: 'Hand Clap', 40: 'Electric Snare',
  41: 'Low Floor Tom', 42: 'Closed Hi-Hat', 43: 'High Floor Tom', 44: 'Pedal Hi-Hat', 45: 'Low Tom', 46: 'Open Hi-Hat',
  47: 'Low-Mid Tom', 48: 'Hi-Mid Tom', 49: 'Crash Cymbal 1', 50: 'High Tom', 51: 'Ride Cymbal 1', 52: 'Chinese Cymbal',
  53: 'Ride Bell', 54: 'Tambourine', 55: 'Splash Cymbal', 56: 'Cowbell', 57: 'Crash Cymbal 2', 58: 'Vibraslap',
  59: 'Ride Cymbal 2', 60: 'Hi Bongo', 61: 'Low Bongo', 62: 'Mute Hi Conga', 63: 'Open Hi Conga', 64: 'Low Conga',
  65: 'High Timbale', 66: 'Low Timbale', 67: 'High Agogo', 68: 'Low Agogo', 69: 'Cabasa', 70: 'Maracas',
  71: 'Short Whistle', 72: 'Long Whistle', 73: 'Short Guiro', 74: 'Long Guiro', 75: 'Claves', 76: 'Hi Wood Block',
  77: 'Low Wood Block', 78: 'Mute Cuica', 79: 'Open Cuica', 80: 'Mute Triangle', 81: 'Open Triangle',
};
export const drumName = (p: number): string => GM_DRUMS[p] ?? noteName(p);

/** One lane per track and channel that holds notes; channel 10 lanes list only the drum sounds they use. */
export function buildLanes(notes: Note[], trackNames: string[], vzoom = 1): Lane[] {
  const groups = new Map<string, Note[]>();
  for (const n of notes) {
    const k = `${n.track}:${n.ch}`;
    const g = groups.get(k);
    if (g) g.push(n);
    else groups.set(k, [n]);
  }
  const keys = [...groups.keys()].sort((a, b) => {
    const [ta, ca] = a.split(':').map(Number);
    const [tb, cb] = b.split(':').map(Number);
    return ta - tb || ca - cb;
  });
  const lanes: Lane[] = [];
  let y = 0;
  for (const k of keys) {
    const ns = groups.get(k)!.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
    const { track, ch } = ns[0];
    const drum = ch === 9;
    let rows: number[];
    if (drum) rows = [...new Set(ns.map((n) => n.pitch))].sort((a, b) => b - a);
    else {
      let lo = 127;
      let hi = 0;
      for (const n of ns) {
        lo = Math.min(lo, n.pitch);
        hi = Math.max(hi, n.pitch);
      }
      lo = Math.max(0, lo - 2);
      hi = Math.min(127, hi + 2);
      while (hi - lo < 11) {
        if (hi < 127) hi++;
        if (hi - lo < 11 && lo > 0) lo--;
      }
      rows = [];
      for (let p = hi; p >= lo; p--) rows.push(p);
    }
    const rowH = Math.round((drum ? DRUM_ROW_H : ROW_H) * vzoom);
    let maxLen = 0;
    for (const n of ns) maxLen = Math.max(maxLen, n.end - n.start);
    const tname = trackNames[track] || `Track ${track + 1}`;
    const height = HEADER_H + rows.length * rowH + 4;
    lanes.push({ track, ch, name: `${tname} · Ch ${ch + 1}${drum ? ' drums' : ''}`, drum, rows, rowOf: new Map(rows.map((p, i) => [p, i])), rowH, y, height, notes: ns, maxLen });
    y += height;
  }
  return lanes;
}

/** First index in a start-sorted note list whose note may still sound at `tick`. */
export function firstVisible(lane: Lane, tick: number): number {
  const from = tick - lane.maxLen;
  let lo = 0;
  let hi = lane.notes.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (lane.notes[m].start < from) lo = m + 1;
    else hi = m;
  }
  return lo;
}

export interface Bar {
  tick: number;
  /** 1-based bar number. */
  n: number;
  len: number;
  beats: number;
  beatLen: number;
}

/** Bars from the meter map up to the end of the music; the last bar ends at or after `length`. */
export function barsOf(meters: MeterPoint[], ppq: number, length: number): Bar[] {
  const bars: Bar[] = [];
  let n = 1;
  for (let i = 0; i < meters.length; i++) {
    const m = meters[i];
    const len = (m.num * ppq * 4) / m.den;
    const stop = Math.min(meters[i + 1]?.tick ?? Infinity, Math.max(length, 1));
    for (let t = m.tick; t < stop; t += len) {
      bars.push({ tick: t, n: n++, len, beats: m.num, beatLen: (ppq * 4) / m.den });
      if (bars.length > 100_000) return bars;
    }
    if (stop >= length) break;
  }
  return bars;
}

/** The bar holding a tick (binary search). */
export function barAt(bars: Bar[], tick: number): Bar {
  let lo = 0;
  let hi = bars.length - 1;
  while (lo < hi) {
    const m = (lo + hi + 1) >> 1;
    if (bars[m].tick <= tick) lo = m;
    else hi = m - 1;
  }
  return bars[lo];
}

/** bar:beat:tick, all 1-based except ticks. */
export function bbt(bars: Bar[], tick: number): string {
  const b = barAt(bars, tick);
  if (!b) return `1:1:${tick}`;
  const inBar = tick - b.tick;
  const beat = Math.floor(inBar / b.beatLen);
  return `${b.n + Math.floor(beat / b.beats)}:${(beat % b.beats) + 1}:${Math.round(inBar - beat * b.beatLen)}`;
}

export const GRIDS: [string, string][] = [
  ['1/4', '1/4'],
  ['1/8', '1/8'],
  ['1/16', '1/16'],
  ['1/32', '1/32'],
  ['1/8T', '1/8 triplets'],
  ['1/16T', '1/16 triplets'],
  ['off', 'Off'],
];

/** Grid step in ticks, or 0 when snapping is off. */
export function gridTicks(grid: string, ppq: number): number {
  const m = /^1\/(\d+)(T?)$/.exec(grid);
  if (!m) return 0;
  const t = (ppq * 4) / Number(m[1]);
  return m[2] ? (t * 2) / 3 : t;
}

export const snapTo = (tick: number, step: number): number => (step > 0 ? Math.round(tick / step) * step : Math.round(tick));
