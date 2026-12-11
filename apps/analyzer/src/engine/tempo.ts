/**
 * Tempo and beat grid from note onsets alone, for input without MIDI clock (proposal §6: inter-onset histogram,
 * then a fit). Onsets that sound together are merged and weighted, so beats (kick + hat + clap) outweigh
 * off-beat hats and the beat period wins over its subdivisions.
 */

export interface Onset {
  t: number;
  /** Salience of the hit: velocity, more for kicks and low notes. */
  w: number;
}

export interface TempoEstimate {
  beatMs: number;
  /** Time of a beat position (bar 1 beat 1 is the first onset's nearest beat). */
  originMs: number;
  confidence: number;
}

const MERGE_MS = 30;
const MAX_IOI = 4000;
const MIN_BEAT_MS = 60000 / 200;
const MAX_BEAT_MS = 60000 / 60;
const SIGMA = 6;

function merge(onsets: Onset[]): Onset[] {
  const out: Onset[] = [];
  for (const o of onsets) {
    const last = out[out.length - 1];
    if (last && o.t - last.t < MERGE_MS) last.w += o.w;
    else out.push({ ...o });
  }
  return out;
}

/** Least-squares fit of onset time against 16th index, given a period guess; a few rounds of re-assignment. */
function refine(ons: Onset[], beatMs: number, t0: number): { beatMs: number; originMs: number; inGrid: number } {
  let b = beatMs / 4;
  let a = t0;
  let inGrid = 0;
  for (let round = 0; round < 4; round++) {
    let sw = 0, sx = 0, sy = 0, sxx = 0, sxy = 0, hit = 0, all = 0;
    for (const o of ons) {
      const n = Math.round((o.t - a) / b);
      const r = o.t - (a + n * b);
      all += o.w;
      if (Math.abs(r) > b / 3) continue;
      hit += o.w;
      sw += o.w;
      sx += o.w * n;
      sy += o.w * o.t;
      sxx += o.w * n * n;
      sxy += o.w * n * o.t;
    }
    const det = sw * sxx - sx * sx;
    if (sw === 0 || det === 0) break;
    b = (sw * sxy - sx * sy) / det;
    a = (sy - b * sx) / sw;
    inGrid = all ? hit / all : 0;
  }
  return { beatMs: b * 4, originMs: a, inGrid };
}

export function estimateTempo(raw: Onset[]): TempoEstimate | null {
  const ons = merge(raw);
  if (ons.length < 8 || ons[ons.length - 1].t - ons[0].t < 2500) return null;
  const hist = new Float64Array(MAX_IOI + 1);
  for (let i = 0; i < ons.length; i++) {
    for (let j = i + 1; j < ons.length; j++) {
      const d = ons[j].t - ons[i].t;
      if (d > MAX_IOI) break;
      hist[Math.round(d)] += ons[i].w * ons[j].w;
    }
  }
  const kernel: number[] = [];
  for (let k = -3 * SIGMA; k <= 3 * SIGMA; k++) kernel.push(Math.exp(-0.5 * (k / SIGMA) ** 2));
  const g = (x: number) => {
    const c = Math.round(x);
    let s = 0;
    for (let k = -3 * SIGMA; k <= 3 * SIGMA; k++) {
      const i = c + k;
      if (i > 0 && i <= MAX_IOI) s += hist[i] * kernel[k + 3 * SIGMA];
    }
    return s;
  };
  let best = 0;
  let bestP = 0;
  for (let p = MIN_BEAT_MS; p <= MAX_BEAT_MS; p += 1) {
    let s = 0;
    for (let m = 1; m <= 4; m++) if (m * p <= MAX_IOI) s += g(m * p);
    // Tempo prior: musicians' tempi cluster around 120 BPM; it settles octave ambiguity (60 vs 120 vs 240).
    const prior = Math.exp(-0.5 * (Math.log2(p / 500) / 0.5) ** 2);
    if (s * prior > best) {
      best = s * prior;
      bestP = p;
    }
  }
  if (!bestP) return null;
  // Fit on the first seconds first, so the 16th index is assigned before small period errors add up.
  const early = ons.filter((o) => o.t - ons[0].t < 4000);
  const first = refine(early.length >= 6 ? early : ons, bestP, ons[0].t);
  const fitAll = refine(ons, first.beatMs, first.originMs);
  // Bar 1 beat 1 at the first onset's nearest beat.
  const n0 = Math.round((ons[0].t - fitAll.originMs) / fitAll.beatMs);
  const span = ons[ons.length - 1].t - ons[0].t;
  return {
    beatMs: fitAll.beatMs,
    originMs: fitAll.originMs + n0 * fitAll.beatMs,
    confidence: Math.max(0, Math.min(1, fitAll.inGrid * Math.min(1, span / 8000))),
  };
}
