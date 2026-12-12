/**
 * Key changes (Score proposal §6.8, phase 3): key detection on sliding 8-bar windows, proposing a change only where a
 * new key signature lasts at least 8 bars. A pure function of the transcribed score, shaped to move into notation's
 * transcription unchanged (TranscriptionInfo.keyChanges); until then Score runs it after transcribing.
 */
import { detectKey, type KeyCandidate, type KeySig } from '@miditools/core';
import { durTicks, type ScoreModel } from '@miditools/notation';

export interface KeyChange {
  /** Bar index (0-based) where the new key starts. */
  measure: number;
  key: KeySig;
  /** Best and runner-up key of the bars from `measure` on, as detectKey gives them. */
  candidates: KeyCandidate[];
}

/** Bars a change must last, and the window detection runs on (§6.8). */
export const KEY_WINDOW_BARS = 8;
/** Below this correlation a window has no clear key and keeps the key in force. */
const MIN_SCORE = 0.5;

/** Duration-weighted pitch-class histogram per bar, melodic parts only (drums excluded, as for the whole piece). */
export function barHistograms(score: ScoreModel): number[][] {
  const out = score.measures.map(() => new Array<number>(12).fill(0));
  for (const p of score.parts) {
    if (p.drum) continue;
    for (const st of p.staves)
      st.measures.forEach((m, mi) => {
        for (const v of m.voices)
          for (const e of v.events) {
            if (e.kind !== 'note' || e.grace) continue;
            const len = durTicks(e);
            for (const n of e.notes) out[mi][((n.pitch % 12) + 12) % 12] += len;
          }
      });
  }
  return out;
}

const sum = (hs: number[][]) => hs.reduce((acc, h) => acc.map((x, i) => x + h[i]), new Array<number>(12).fill(0));

/** Pitch classes of a key signature's scale (the mode doesn't change which notes it holds). */
function scaleOf(fifths: number): Set<number> {
  const tonic = (((fifths * 7) % 12) + 12) % 12;
  return new Set([0, 2, 4, 5, 7, 9, 11].map((x) => (x + tonic) % 12));
}
const outside = (h: number[], fifths: number) => {
  const sc = scaleOf(fifths);
  return h.reduce((acc, x, pc) => acc + (sc.has(pc) ? 0 : x), 0);
};

/**
 * Proposed key changes after the opening key, in bar order. Only a change of signature counts: a move to the
 * relative major or minor keeps the same signature and is left alone (§6.8, modal material).
 */
export function detectKeyChanges(score: ScoreModel, opening: KeySig, windowBars = KEY_WINDOW_BARS): KeyChange[] {
  const hists = barHistograms(score);
  const n = hists.length;
  if (n < 2 * windowBars) return [];
  // The local key of a bar: detection on the window around it, so the local key turns where most of the window has.
  const before = Math.floor((windowBars - 1) / 2);
  const local = hists.map((_, b) => {
    const from = Math.max(0, Math.min(n - windowBars, b - before));
    const best = detectKey(sum(hists.slice(from, from + windowBars)))[0];
    return best.score >= MIN_SCORE ? best : null;
  });
  const changes: KeyChange[] = [];
  let current = opening;
  let b = 1;
  while (b < n) {
    const k = local[b];
    if (!k || k.fifths === current.fifths) {
      b++;
      continue;
    }
    // A run of bars with this signature (bars without a clear key don't break it).
    let end = b;
    while (end < n && (!local[end] || local[end]!.fifths === k.fifths)) end++;
    if (end - b < windowBars) {
      b = end;
      continue;
    }
    // Place the bar line: the split near the run's start that leaves the fewest notes outside each side's scale.
    let at = b;
    let bestCost = Infinity;
    for (let x = Math.max(1, b - before - 1); x <= Math.min(n - windowBars, b + before + 1); x++) {
      let cost = 0;
      for (let y = Math.max(0, b - windowBars); y < Math.min(n, b + windowBars); y++) cost += y < x ? outside(hists[y], current.fifths) : outside(hists[y], k.fifths);
      if (cost < bestCost) [at, bestCost] = [x, cost];
    }
    const candidates = detectKey(sum(hists.slice(at, at + windowBars)));
    const key = candidates.find((c) => c.fifths === k.fifths) ?? k;
    changes.push({ measure: at, key: { fifths: key.fifths, mode: key.mode }, candidates });
    current = key;
    b = Math.max(end, at + windowBars);
  }
  return changes;
}
