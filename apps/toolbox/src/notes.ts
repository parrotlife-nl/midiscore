/** Notes, tempo, meter and length of a file model: what operations and the inspector need to reason musically. */
import type { EventData, MidiFileModel, Track } from './types';

export interface Note {
  track: number;
  /** MIDI channel 0–15. */
  ch: number;
  pitch: number;
  vel: number;
  start: number;
  /** Tick of the note-off, or the track's end for a note that never ends. */
  end: number;
  /** [track index, event index] of the note-on. */
  on: [number, number];
  /** [track index, event index] of the note-off; missing for a note that never ends. */
  off?: [number, number];
}

export const isNoteOn = (e: EventData): boolean => e.type === 'noteOn' && e.velocity > 0;
export const isNoteOff = (e: EventData): boolean => e.type === 'noteOff' || (e.type === 'noteOn' && e.velocity === 0);
export const isChannelEvent = (e: EventData): e is ChannelEvent => CHANNEL_TYPES.has(e.type);
export type ChannelEvent = Extract<EventData, { type: ChannelType }>;
type ChannelType = 'noteOn' | 'noteOff' | 'noteAftertouch' | 'controller' | 'programChange' | 'channelAftertouch' | 'pitchBend';
const CHANNEL_TYPES = new Set<string>(['noteOn', 'noteOff', 'noteAftertouch', 'controller', 'programChange', 'channelAftertouch', 'pitchBend']);

/** Last tick of a track: its end-of-track, or a later event (the writer puts end-of-track there). */
export function trackEnd(t: Track): number {
  let end = t.end;
  for (const e of t.events) if (e.tick > end) end = e.tick;
  return end;
}

/**
 * Pairs note-ons with note-offs, first in first out per track, channel and pitch. At one tick, note-offs close notes
 * that started earlier before that tick's note-ons open new ones (so a note ending where the same pitch starts
 * again pairs right); a note-off with nothing earlier to close may close a note-on of the same tick.
 */
export function pairNotes(file: MidiFileModel): Note[] {
  const notes: Note[] = [];
  file.tracks.forEach((track, ti) => {
    const open = new Map<number, Note[]>();
    const evs = track.events;
    const close = (k: number) => {
      const e = evs[k].ev as { channel: number; noteNumber: number };
      const q = open.get(e.channel * 128 + e.noteNumber);
      return q;
    };
    for (let i = 0; i < evs.length; ) {
      const tick = evs[i].tick;
      let j = i;
      while (j < evs.length && evs[j].tick === tick) j++;
      const later: number[] = [];
      for (let k = i; k < j; k++) {
        if (!isNoteOff(evs[k].ev)) continue;
        const q = close(k);
        if (q?.length && q[0].start < tick) {
          const n = q.shift()!;
          n.end = tick;
          n.off = [ti, k];
        } else later.push(k);
      }
      for (let k = i; k < j; k++) {
        const e = evs[k].ev;
        if (!isNoteOn(e) || e.type !== 'noteOn') continue;
        const n: Note = { track: ti, ch: e.channel, pitch: e.noteNumber, vel: e.velocity, start: tick, end: tick, on: [ti, k] };
        notes.push(n);
        const key = e.channel * 128 + e.noteNumber;
        const q = open.get(key);
        if (q) q.push(n);
        else open.set(key, [n]);
      }
      for (const k of later) {
        const q = close(k);
        if (!q?.length) continue; // a note-off without a note-on: nothing to pair
        const n = q.shift()!;
        n.end = tick;
        n.off = [ti, k];
      }
      i = j;
    }
    const end = trackEnd(track);
    for (const q of open.values()) for (const n of q) n.end = Math.max(end, n.start);
  });
  return notes;
}

/** Ticks per quarter. An SMPTE file has none; 480 stands in for it (the summary warns). */
export function ppqOf(file: MidiFileModel): number {
  return 'ppq' in file.division && file.division.ppq > 0 ? file.division.ppq : 480;
}

export const isSmpte = (file: MidiFileModel): boolean => !('ppq' in file.division);

export interface TempoPoint {
  tick: number;
  usPerBeat: number;
  bpm: number;
}

export interface MeterPoint {
  tick: number;
  num: number;
  den: number;
}

/** Tempo changes of every track in tick order, starting with 120 BPM at tick 0 when the file sets none there. */
export function tempoMap(file: MidiFileModel): TempoPoint[] {
  const pts: TempoPoint[] = [];
  for (const t of file.tracks) for (const { tick, ev } of t.events) if (ev.type === 'setTempo') pts.push({ tick, usPerBeat: ev.microsecondsPerBeat, bpm: 60e6 / ev.microsecondsPerBeat });
  return dedupe(pts, { tick: 0, usPerBeat: 500000, bpm: 120 });
}

/** Meter changes in tick order, starting with 4/4 at tick 0 when the file sets none there. */
export function meterMap(file: MidiFileModel): MeterPoint[] {
  const pts: MeterPoint[] = [];
  for (const t of file.tracks) for (const { tick, ev } of t.events) if (ev.type === 'timeSignature') pts.push({ tick, num: ev.numerator, den: ev.denominator });
  return dedupe(pts, { tick: 0, num: 4, den: 4 });
}

/** Stable by tick; at one tick the last change wins. */
function dedupe<T extends { tick: number }>(pts: T[], first: T): T[] {
  const sorted = pts.map((p, i) => ({ p, i })).sort((a, b) => a.p.tick - b.p.tick || a.i - b.i).map((x) => x.p);
  const out: T[] = [];
  for (const p of sorted) {
    if (out.length && out[out.length - 1].tick === p.tick) out[out.length - 1] = p;
    else out.push(p);
  }
  if (!out.length || out[0].tick > 0) out.unshift(first);
  return out;
}

/** Seconds at a tick, following the tempo map (or the SMPTE frame rate, which has no tempo). */
export function ticksToSeconds(file: MidiFileModel, tick: number, tempos = tempoMap(file)): number {
  const dv = file.division;
  if (!('ppq' in dv)) return tick / ((dv.fps === 29 ? 29.97 : dv.fps) * dv.ticksPerFrame);
  const ppq = ppqOf(file);
  let s = 0;
  for (let i = 0; i < tempos.length; i++) {
    const a = tempos[i];
    if (a.tick >= tick) break;
    const b = Math.min(tick, tempos[i + 1]?.tick ?? Infinity);
    s += ((b - a.tick) / ppq) * (a.usPerBeat / 1e6);
  }
  return s;
}

/** Position in bars from the start, 0-based and fractional; a meter change starts a new bar. */
export function barPosition(meters: MeterPoint[], ppq: number, tick: number): number {
  let bars = 0;
  for (let i = 0; i < meters.length; i++) {
    const m = meters[i];
    if (m.tick > tick) break;
    const len = (m.num * ppq * 4) / m.den;
    const next = meters[i + 1]?.tick;
    if (next !== undefined && next <= tick) bars += Math.ceil((next - m.tick) / len - 1e-9);
    else bars += (tick - m.tick) / len;
  }
  return bars;
}

/** Tick where bar `bar` starts, counting from 0 (bar 0 starts at tick 0); a meter change starts a new bar. */
export function barTick(meters: MeterPoint[], ppq: number, bar: number): number {
  let left = bar;
  for (let i = 0; i < meters.length; i++) {
    const m = meters[i];
    const len = (m.num * ppq * 4) / m.den;
    const next = meters[i + 1]?.tick;
    const seg = next === undefined ? Infinity : Math.ceil((next - m.tick) / len - 1e-9);
    if (left < seg) return Math.round(m.tick + left * len);
    left -= seg;
  }
  return 0;
}

/** The meter in effect at a tick. */
export const meterAt = (meters: MeterPoint[], tick: number): MeterPoint => meters.filter((m) => m.tick <= tick).at(-1) ?? meters[0];

/** Microseconds per beat in effect at a tick. */
export const tempoAt = (tempos: TempoPoint[], tick: number): number => (tempos.filter((t) => t.tick <= tick).at(-1) ?? tempos[0]).usPerBeat;

/** Bar number (1-based) of a tick. */
export const barOf = (meters: MeterPoint[], ppq: number, tick: number): number => Math.floor(barPosition(meters, ppq, tick) + 1e-9) + 1;

/** Length of a file in ticks (last end-of-track), whole bars and seconds. */
export function fileLength(file: MidiFileModel): { ticks: number; bars: number; seconds: number } {
  const ticks = Math.max(0, ...file.tracks.map(trackEnd));
  return { ticks, bars: Math.ceil(barPosition(meterMap(file), ppqOf(file), ticks) - 1e-9), seconds: ticksToSeconds(file, ticks) };
}

/** Name of a track: its first track-name event, or empty. */
export function trackName(t: Track): string {
  const e = t.events.find((x) => x.ev.type === 'trackName');
  return e && e.ev.type === 'trackName' ? e.ev.text.trim() : '';
}

/** A drum track plays notes on channel 10 (index 9) or is named like one. */
export function isDrumTrack(t: Track): boolean {
  return t.events.some((e) => e.ev.type === 'noteOn' && e.ev.channel === 9) || /drum|perc|kit/i.test(trackName(t));
}

/** Channels 0–15 used by a track's channel events. */
export function channelsOf(t: Track): number[] {
  const s = new Set<number>();
  for (const { ev } of t.events) if (isChannelEvent(ev)) s.add(ev.channel);
  return [...s].sort((a, b) => a - b);
}

/** Meta events that do not make a track worth keeping on their own. */
const NAME_ONLY = new Set(['trackName', 'instrumentName', 'portPrefix', 'channelPrefix']);

/**
 * A track is empty when it holds nothing but its name (and port or channel prefix). The first track of a type 1
 * file is never empty: it is the conductor track other tracks are timed against.
 */
export function isEmptyTrack(file: MidiFileModel, index: number): boolean {
  if (index === 0 && file.format === 1) return false;
  return file.tracks[index].events.every((e) => NAME_ONLY.has(e.ev.type));
}

const groupKey = (n: Note) => `${n.track}:${n.ch}:${n.pitch}`;

/** Notes grouped per track, channel and pitch, each group in start order. */
export function byVoice(notes: Note[]): Note[][] {
  const m = new Map<string, Note[]>();
  for (const n of notes) {
    const g = m.get(groupKey(n));
    if (g) g.push(n);
    else m.set(groupKey(n), [n]);
  }
  for (const g of m.values()) g.sort((a, b) => a.start - b.start || a.on[1] - b.on[1]);
  return [...m.values()];
}

/** Pairs [earlier, later] of notes on the same track, channel and pitch where the later starts before the earlier ends. */
export function overlapping(notes: Note[]): [Note, Note][] {
  const out: [Note, Note][] = [];
  for (const g of byVoice(notes)) for (let i = 1; i < g.length; i++) if (g[i].start > g[i - 1].start && g[i].start < g[i - 1].end) out.push([g[i - 1], g[i]]);
  return out;
}

/** Groups of two or more notes on the same track, channel, pitch and tick, loudest first (ties keep file order). */
export function duplicates(notes: Note[]): Note[][] {
  const out: Note[][] = [];
  for (const g of byVoice(notes))
    for (let i = 0; i < g.length; ) {
      let j = i + 1;
      while (j < g.length && g[j].start === g[i].start) j++;
      if (j - i > 1) out.push(g.slice(i, j).sort((a, b) => b.vel - a.vel || a.on[1] - b.on[1]));
      i = j;
    }
  return out;
}
