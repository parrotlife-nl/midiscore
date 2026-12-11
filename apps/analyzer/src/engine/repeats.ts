/** Repetition (proposal §6): bars compared note by note per 16th step; the shortest repeating length is the loop. */

export const MAX_LOOP_BARS = 8;

/** Share of note-steps two bars have in common (Jaccard); two empty bars are the same. */
export function similarity(a: Set<number>, b: Set<number>): number {
  if (!a.size && !b.size) return 1;
  let common = 0;
  for (const x of a) if (b.has(x)) common++;
  return common / (a.size + b.size - common);
}

/**
 * Shortest length L whose bar-to-bar-L-earlier agreement is within a hair of the best length's; null when even
 * the best length repeats poorly. `identical` is the share of bars exactly equal to the bar one loop earlier.
 */
export function loopLength(n: number, sim: (i: number, j: number) => number, minScore: number): { bars: number; identical: number } | null {
  const scores: { L: number; mean: number; identical: number }[] = [];
  // At least two bar pairs per length, so a 4-bar loop shows in 6 bars.
  for (let L = 1; L <= Math.min(MAX_LOOP_BARS, n - 2); L++) {
    let s = 0, same = 0, pairs = 0;
    for (let i = L; i < n; i++) {
      const x = sim(i, i - L);
      s += x;
      if (x >= 1 - 1e-9) same++;
      pairs++;
    }
    scores.push({ L, mean: s / pairs, identical: same / pairs });
  }
  if (!scores.length) return null;
  const best = Math.max(...scores.map((x) => x.mean));
  if (best < minScore) return null;
  const pick = scores.find((x) => x.mean >= best - 0.02)!;
  return { bars: pick.L, identical: pick.identical };
}
