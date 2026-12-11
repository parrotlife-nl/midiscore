/**
 * Where the beat is (proposal §6.2): converts raw event times to ticks (480/quarter) from bar 1 beat 1,
 * and extracts note on/off pairs (§5.1).
 */
import { PPQ } from '../model/fraction';
import type { TempoMap } from './tempo';
import type { RawRecording, Meter } from '../model/raw';
import { isClock, isContinue, isSongPosition, isStart } from '../model/raw';

export interface RawNote {
  ch: number;
  pitch: number;
  vel: number;
  /** ticks from bar 1 beat 1 (may be fractional / slightly negative) */
  on: number;
  off: number;
  tOn: number;
  tOff: number;
}

export interface Timeline {
  toTicks(t: number): number;
  /** Tempo changes in ticks (bpm in quarters). First entry at 0. */
  tempoMap: TempoMap;
  meterMap: { at: number; meter: Meter }[];
  keyMap: { at: number; fifths: number; mode: 'major' | 'minor' }[];
  /** Tick where the recording ends. */
  end: number;
}

const PULSE_TICKS = PPQ / 24;

export function buildTimeline(raw: RawRecording, defaultBpm: number): Timeline {
  if (raw.source === 'midifile') {
    const ppq = raw.timing.ppq ?? PPQ;
    const k = PPQ / ppq;
    const last = raw.events.length ? raw.events[raw.events.length - 1].t : 0;
    return {
      toTicks: (t) => t * k,
      tempoMap: normaliseTempo((raw.timing.tempoMap ?? []).map((e) => ({ at: e.at * k, bpm: e.bpm })), defaultBpm),
      meterMap: (raw.timing.meterMap ?? []).map((e) => ({ at: e.at * k, meter: e.meter })),
      keyMap: (raw.timing.keyMap ?? []).map((e) => ({ ...e, at: e.at * k })),
      end: last * k,
    };
  }
  if (raw.timing.clock) {
    const tl = clockTimeline(raw);
    if (tl) return tl;
  }
  const bpm = raw.timing.bpm ?? defaultBpm;
  const origin = raw.timing.origin ?? (raw.events[0]?.t ?? 0);
  const toTicks = (t: number) => ((t - origin) * bpm * PPQ) / 60000;
  const stop = raw.timing.stop ?? (raw.events.length ? raw.events[raw.events.length - 1].t : origin);
  return { toTicks, tempoMap: [{ at: 0, bpm }], meterMap: [], keyMap: [], end: toTicks(stop) };
}

function normaliseTempo(map: { at: number; bpm: number }[], fallback: number) {
  const m = [...map].sort((a, b) => a.at - b.at);
  if (!m.length || m[0].at > 0) m.unshift({ at: 0, bpm: m[0]?.bpm ?? fallback });
  const out: { at: number; bpm: number }[] = [];
  for (const e of m) {
    const bpm = Math.round(e.bpm * 10) / 10;
    if (out.length && out[out.length - 1].at === e.at) out[out.length - 1].bpm = bpm;
    else if (!out.length || out[out.length - 1].bpm !== bpm) out.push({ at: e.at, bpm });
  }
  return out;
}

/** MIDI clock: positions come from counting pulses, interpolated between the two surrounding pulses. */
function clockTimeline(raw: RawRecording): Timeline | null {
  const times: number[] = [];
  const pulses: number[] = [];
  let pos = raw.timing.startPulse ?? 0;
  let started = false;
  let pendingPos: number | null = null;
  for (const e of raw.events) {
    const b = e.bytes;
    if (isStart(b)) {
      pendingPos = 0;
      // A Start restarts the song: forget earlier pulses so bar 1 = Start.
      times.length = 0;
      pulses.length = 0;
      started = true;
    } else if (isSongPosition(b)) {
      pendingPos = ((b[2] << 7) | b[1]) * 6;
    } else if (isContinue(b)) {
      started = true;
    } else if (isClock(b)) {
      if (pendingPos !== null) {
        pos = pendingPos;
        pendingPos = null;
      } else if (times.length) pos += 1;
      times.push(e.t);
      pulses.push(pos);
    }
  }
  if (times.length < 2) return null;
  // Recording joined mid-song without Start: start the score at the bar line before the first pulse (4/4 assumed here;
  // bar alignment is refined by the meter map later).
  let offsetPulse = 0;
  if (!started || pulses[0] > 0) offsetPulse = Math.floor(pulses[0] / 96) * 96;

  const avgInterval = (i: number) => {
    const a = Math.max(0, i - 24);
    const n = i - a;
    return n > 0 ? (times[i] - times[a]) / (pulses[i] - pulses[a] || n) : 20.833;
  };
  const toPulse = (t: number): number => {
    if (t <= times[0]) return pulses[0] + (t - times[0]) / avgInterval(Math.min(24, times.length - 1));
    const last = times.length - 1;
    if (t >= times[last]) return pulses[last] + (t - times[last]) / avgInterval(last);
    let lo = 0;
    let hi = last;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (times[mid] <= t) lo = mid;
      else hi = mid;
    }
    const span = times[hi] - times[lo];
    const dp = pulses[hi] - pulses[lo];
    return pulses[lo] + (span > 0 ? ((t - times[lo]) / span) * dp : 0);
  };
  if (!started && raw.timing.phaseUnknown) {
    // Joined a running sequence without Start or Song Position: the pulse count says nothing about where the beat is.
    // Find it from the note onsets, then start bar 1 on the beat at or before the first note.
    const onsets: { p: number; vel: number }[] = [];
    for (const e of raw.events) if ((e.bytes[0] & 0xf0) === 0x90 && e.bytes[2] > 0) onsets.push({ p: toPulse(e.t), vel: e.bytes[2] });
    const beat = beatPhase(onsets);
    if (beat !== null) offsetPulse = beat + Math.floor((onsets[0].p + 1.5 - beat) / 24) * 24;
  }
  const toTicks = (t: number) => (toPulse(t) - offsetPulse) * PULSE_TICKS;

  // Tempo per bar (4/4 pulses = 96), moving average; change only if > 2 BPM for more than one bar.
  const barBpm: { at: number; bpm: number }[] = [];
  const firstBar = Math.floor((pulses[0] - offsetPulse) / 96);
  const lastBar = Math.floor((pulses[pulses.length - 1] - offsetPulse) / 96);
  let j = 0;
  for (let bar = firstBar; bar <= lastBar; bar++) {
    const p0 = bar * 96 + offsetPulse;
    const p1 = p0 + 96;
    while (j < pulses.length && pulses[j] < p0) j++;
    let k = j;
    while (k < pulses.length && pulses[k] < p1) k++;
    if (k - j >= 2) {
      const iv = (times[k - 1] - times[j]) / (pulses[k - 1] - pulses[j]);
      barBpm.push({ at: bar * 96 * PULSE_TICKS, bpm: Math.round((60000 / (iv * 24)) * 10) / 10 });
    }
  }
  const tempoMap: { at: number; bpm: number }[] = [];
  if (barBpm.length) {
    tempoMap.push({ at: 0, bpm: barBpm[0].bpm });
    let cur = barBpm[0].bpm;
    for (let i = 1; i < barBpm.length - 1; i++) {
      if (Math.abs(barBpm[i].bpm - cur) > 2 && Math.abs(barBpm[i + 1].bpm - cur) > 2) {
        cur = barBpm[i].bpm;
        tempoMap.push({ at: barBpm[i].at, bpm: cur });
      }
    }
  } else tempoMap.push({ at: 0, bpm: 120 });
  const stop = raw.timing.stop ?? times[times.length - 1];
  return { toTicks, tempoMap, meterMap: [], keyMap: [], end: toTicks(stop) };
}

/**
 * Pulse (0-23) where quarter-note beats fall, from note onsets in clock pulses: first the 16th grid (the phase,
 * modulo 6, that onsets sit closest to), then which of its four 16ths is the beat (most onsets, velocity weighted).
 * Null without enough notes.
 */
export function beatPhase(onsets: { p: number; vel: number }[]): number | null {
  if (onsets.length < 4) return null;
  const dist = (x: number, period: number) => {
    const d = ((x % period) + period) % period;
    return Math.min(d, period - d);
  };
  let grid = 0;
  let best = Infinity;
  for (let o = 0; o < 6; o += 0.5) {
    const cost = onsets.reduce((a, n) => a + Math.min(dist(n.p - o, 6), 2), 0);
    if (cost < best - 1e-9) {
      best = cost;
      grid = o;
    }
  }
  let beat = grid;
  let score = -1;
  for (let k = 0; k < 4; k++) {
    const o = grid + k * 6;
    const s = onsets.reduce((a, n) => a + (dist(n.p - o, 24) <= 1.5 ? 1 + n.vel / 127 : 0), 0);
    if (s > score + 1e-9) {
      score = s;
      beat = o;
    }
  }
  return beat;
}

/** Pair note on/off per (channel, pitch), first in first out; velocity 0 = off; held notes end at the end. */
export function extractNotes(raw: RawRecording, tl: Timeline): RawNote[] {
  const open = new Map<number, { t: number; vel: number }[]>();
  const out: RawNote[] = [];
  const endT = raw.source === 'live' ? raw.timing.stop : undefined;
  for (const e of raw.events) {
    const [status, d1, d2] = e.bytes;
    const type = status & 0xf0;
    const ch = status & 0x0f;
    if (type !== 0x90 && type !== 0x80) continue;
    const key = ch * 128 + d1;
    if (type === 0x90 && d2 > 0) {
      const q = open.get(key) ?? [];
      q.push({ t: e.t, vel: d2 });
      open.set(key, q);
    } else {
      const q = open.get(key);
      const start = q?.shift();
      if (start) out.push(mk(ch, d1, start.vel, start.t, e.t, tl));
    }
  }
  const lastT = endT ?? (raw.events.length ? raw.events[raw.events.length - 1].t : 0);
  for (const [key, q] of open) {
    for (const s of q) out.push(mk(Math.floor(key / 128), key % 128, s.vel, s.t, Math.max(lastT, s.t), tl));
  }
  out.sort((a, b) => a.on - b.on || a.pitch - b.pitch);
  return out;
}

function mk(ch: number, pitch: number, vel: number, tOn: number, tOff: number, tl: Timeline): RawNote {
  return { ch, pitch, vel, on: tl.toTicks(tOn), off: tl.toTicks(tOff), tOn, tOff };
}
