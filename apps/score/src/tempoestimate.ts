/**
 * Tempo estimation without clock (Score proposal §6.2, option 4, phase 3): the beat from the note onsets, the
 * downbeat from where the low drums and accents fall. A pure function of a live take, shaped to move into core's
 * timeline beside buildTimeline unchanged; the result is always shown for the user to confirm.
 */
import { beatsOf, type Meter, type RawRecording } from '@miditools/core';

export interface TempoEstimate {
  /** Quarter notes per minute, rounded to 0.1, as RawTiming.bpm counts it. */
  bpm: number;
  /** Time (ms) of bar 1 beat 1: the first downbeat at or before the first note. */
  origin: number;
  /** 0–1: how closely the onsets keep to the beat grid. */
  confidence: number;
}

/** Fewer onsets than this give no estimate worth showing. */
const MIN_ONSETS = 8;
/** Onsets closer than this are one onset (a chord, a flam). */
const CHORD_MS = 30;
/** Pulse rates searched (per minute): from slow beats to fast 16ths. */
const MIN_RATE = 40;
const MAX_RATE = 800;
/** Multiplicative search step: fine enough that a long take's coherence peak isn't stepped over. */
const RATE_STEP = 1.0003;
/** The beat rate a take most likely has, to choose among the subdivisions of the pulse. */
const LIKELY_RATE = 110;
/** A pulse kept by fewer of the onsets than this is no steady beat. */
const MIN_COHERENCE = 0.6;

interface Onset {
  t: number;
  /** Weight for the beat: louder onsets and chords count more. */
  w: number;
  /** Weight for the downbeat: low drums, bass notes and accents. */
  down: number;
}

function onsetsOf(raw: RawRecording, drumChannels: number[]): Onset[] {
  const out: Onset[] = [];
  for (const e of raw.events) {
    const [st, p, v] = e.bytes;
    if ((st & 0xf0) !== 0x90 || !v) continue;
    const ch = st & 15;
    const drum = drumChannels.includes(ch);
    // A kick (GM 35/36) marks the downbeat most; a low bass note less; an accent anywhere a little.
    const down = (drum ? (p === 35 || p === 36 ? 3 : 0) : p < 48 ? 1.5 : 0) + (v >= 100 ? 1 : 0);
    const last = out[out.length - 1];
    if (last && e.t - last.t < CHORD_MS) {
      last.w += v / 127;
      last.down = Math.max(last.down, down);
    } else out.push({ t: e.t, w: 0.5 + v / 127, down });
  }
  return out;
}

/** How well the onsets keep to a beat of `period` ms: the length of their weighted mean phase vector (0–1). */
function coherence(on: Onset[], period: number): { mag: number; phase: number } {
  let re = 0;
  let im = 0;
  let sw = 0;
  for (const o of on) {
    const a = (2 * Math.PI * o.t) / period;
    re += o.w * Math.cos(a);
    im += o.w * Math.sin(a);
    sw += o.w;
  }
  return { mag: Math.hypot(re, im) / sw, phase: Math.atan2(im, re) };
}

/**
 * Least-squares fit of beat times to the onsets that sit near a beat, so a long take gets its tempo exactly rather
 * than to the search step.
 */
function refine(on: Onset[], period: number, first: number): { period: number; first: number } {
  let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (const o of on) {
    const k = Math.round((o.t - first) / period);
    if (Math.abs(o.t - (first + k * period)) > period / 8) continue;
    n++;
    sx += k;
    sy += o.t;
    sxx += k * k;
    sxy += k * o.t;
  }
  const d = n * sxx - sx * sx;
  if (n < MIN_ONSETS || !d) return { period, first };
  const p = (n * sxy - sx * sy) / d;
  return { period: p, first: (sy - p * sx) / n };
}

/** The estimate for a live take without clock, or null when there are too few notes or no steady beat. */
export function estimateTempo(raw: RawRecording, meter: Meter, drumChannels: number[] = [9]): TempoEstimate | null {
  const on = onsetsOf(raw, drumChannels);
  if (on.length < MIN_ONSETS) return null;
  // Every multiple of a pulse's rate keeps to it as well as the pulse itself, but a slower rate loses the notes between
  // its beats. So the pulse (tatum) is the slowest rate about as coherent as the best: the finest grid the notes need.
  const rates: number[] = [];
  const mags: number[] = [];
  for (let r = MIN_RATE; r <= MAX_RATE; r *= RATE_STEP) {
    rates.push(r);
    mags.push(coherence(on, 60000 / r).mag);
  }
  const top = Math.max(...mags);
  if (top < MIN_COHERENCE) return null;
  let i = mags.findIndex((m) => m >= 0.85 * top);
  while (i + 1 < mags.length && mags[i + 1] >= mags[i]) i++;
  const tatum = 60000 / rates[i];
  // The beat: the tatum, or a group of 2, 4 (or 3, 6 in compound meters) of it, whichever is nearest the likely rate.
  const { beats, len } = beatsOf(meter);
  const groups = len === 720 ? [1, 3, 6] : [1, 2, 4];
  const per = groups.reduce((b, g) => (Math.abs(Math.log2(rates[i] / g / LIKELY_RATE)) < Math.abs(Math.log2(rates[i] / b / LIKELY_RATE)) ? g : b));
  // Fit the tatum grid to the onsets, from the tatum nearest the first onset.
  const t0 = on[0].t;
  const c = coherence(on, tatum);
  let first = (c.phase / (2 * Math.PI)) * tatum;
  first += Math.round((t0 - first) / tatum) * tatum;
  const fit = refine(on, tatum, first);
  // The downbeat: the tatum of the bar where low drums, bass and accents fall most.
  const slots = beats * per;
  const weight = new Array<number>(slots).fill(0);
  for (const o of on) {
    const k = Math.round((o.t - fit.first) / fit.period);
    if (Math.abs(o.t - (fit.first + k * fit.period)) > fit.period / 4) continue;
    weight[((k % slots) + slots) % slots] += o.down + o.w * 0.1;
  }
  const down = weight.indexOf(Math.max(...weight));
  const barMs = slots * fit.period;
  // First downbeat at or before the first onset (an onset up to a quarter tatum early counts as on it).
  let origin = fit.first + down * fit.period;
  while (origin > t0 + fit.period / 4) origin -= barMs;
  while (origin + barMs <= t0 + fit.period / 4) origin += barMs;
  const quarterRate = (60000 / (fit.period * per)) * (len / 480);
  return { bpm: Math.round(quarterRate * 10) / 10, origin, confidence: Math.round(coherence(on, fit.period).mag * 100) / 100 };
}
