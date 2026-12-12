/**
 * Swing and timing of one voice on a ms timeline (Core spec §4.5; Analyzer proposal §6): swing from the straight
 * grid, then push/pull and spread from the swung grid, so swing and push/pull stay independent (fixture convention
 * `swing_pct` / `offset_ms`). `detectSwing` in quantize.ts is the tick-based reading Score transcribes with.
 */
import { performanceSpread } from '../stats/index';
import { verdict, type VerdictResult } from '../verdicts/index';

export interface TimedOnset {
  /** Position in beats. */
  pos: number;
  /** Local beat length, ms. */
  beatMs: number;
}

export interface TimingFigures {
  swingPct: number | null;
  swingGrid: '8th' | '16th' | null;
  offsetMs: number | null;
  offsetPct16: number | null;
  spreadMs: number | null;
  spread: VerdictResult | null;
}

/** Classify within a pair (0..1 of the pair): near its start, or the off-beat note of the pair. */
const OFF_LO = 0.3;
const OFF_HI = 0.85;
/** A voice swings at a pair size when at least this share of its notes (and 4 notes) fall on that off-beat. */
const OFF_SHARE = 0.1;
/** Pairs within 2% of even count as straight. */
const STRAIGHT = 0.02;

interface PairStats {
  offs: number;
  offMean: number;
  onDev: number;
}

function pairStats(onsets: TimedOnset[], pairBeats: number): PairStats {
  let offs = 0, offSum = 0, ons = 0, onSum = 0;
  for (const o of onsets) {
    const u = o.pos / pairBeats;
    const f = u - Math.floor(u);
    if (f >= OFF_LO && f <= OFF_HI) {
      offs++;
      offSum += f;
    } else {
      ons++;
      onSum += f > 0.5 ? f - 1 : f;
    }
  }
  return { offs, offMean: offs ? offSum / offs : 0, onDev: ons ? onSum / ons : 0 };
}

/** Grid points within one pair (fractions of the pair), for the swung 16th grid. */
function gridPoints(grid: '8th' | '16th' | null, s: number): { pair: number; points: number[] } {
  if (grid === '8th') return { pair: 1, points: [0, s / 2, s, s + (1 - s) / 2, 1] };
  return { pair: 0.5, points: [0, s, 1] };
}

/** Swing (8th or 16th pairs, % of the pair), push/pull and spread of one voice's onsets. */
export function voiceTiming(onsets: TimedOnset[], precisionFloorMs: number): TimingFigures {
  const none: TimingFigures = { swingPct: null, swingGrid: null, offsetMs: null, offsetPct16: null, spreadMs: null, spread: null };
  if (!onsets.length) return none;
  const min = Math.max(4, OFF_SHARE * onsets.length);
  const p16 = pairStats(onsets, 0.5);
  const p8 = pairStats(onsets, 1);
  let grid: '8th' | '16th' | null = null;
  let s = 0.5;
  let pairs: PairStats | null = null;
  // The on-beat notes' own push/pull is taken out, so a laid-back voice does not read as swung.
  const swing = (p: PairStats) => p.offMean - p.onDev;
  // A 16th swing places the off-beat 16th at or after half the pair; off-beats well before half are the late 8th
  // of an 8th swing (a 2:1 8th swing puts its off-beat at 0.67 of the beat, 0.33 into the second 16th pair).
  if (p16.offs >= min && swing(p16) >= 0.5 - STRAIGHT) {
    grid = '16th';
    pairs = p16;
  } else if (p8.offs >= min) {
    // Off-beat 8ths only: 8th pairs, swung or straight. Straight 8th pairs have the same grid points as straight
    // 16ths, so only the label differs: it says what the voice plays.
    grid = '8th';
    pairs = p8;
  }
  // Near-even pairs are straight: otherwise timing noise on the off-beats would move the swung grid and take
  // the off-beat notes' push/pull out of the mean.
  if (pairs && Math.abs(swing(pairs) - 0.5) > STRAIGHT) s = swing(pairs);
  const { pair, points } = gridPoints(grid, s);
  const offsets: number[] = [];
  for (const o of onsets) {
    const u = o.pos / pair;
    const f = u - Math.floor(u);
    let best = Infinity;
    for (const p of points) if (Math.abs(f - p) < Math.abs(best)) best = f - p;
    offsets.push(best * pair * o.beatMs);
  }
  const ps = performanceSpread(offsets);
  const beatMs = onsets.reduce((a, o) => a + o.beatMs, 0) / onsets.length;
  return {
    // Without off-beat notes nothing pulls the pair apart: the voice plays straight 16ths.
    swingPct: onsets.length >= 4 ? s * 100 : null,
    swingGrid: onsets.length >= 4 ? (grid ?? '16th') : null,
    offsetMs: ps.pushPull,
    offsetPct16: (ps.pushPull / (beatMs / 4)) * 100,
    spreadMs: ps.spread,
    spread: verdict('performance-spread', ps.spread, { samples: ps.n, precisionFloorMs }),
  };
}
