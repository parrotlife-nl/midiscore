/**
 * Mode stage after the major/minor key detection (Core spec §4.5): which seven-note collection the music uses and
 * which of its notes is home.
 *
 * Home is decided by four pieces of evidence: the duration-weighted pitch classes, the bass (lowest note per beat),
 * the chord roots and the chord on each phrase's first beat. Each candidate mode gets a profile (tonic strongest,
 * then fifth and third, then the other scale notes, notes outside the scale lowest) and is scored by correlation
 * with each piece of evidence.
 */
import { vocabulary } from '../profiles/vocabulary';
import { detectKey } from './spelling';


/** Natural minor is reported as `minor` (the MusicXML synonym of aeolian), ionian as `major`. */
export const KEY_MODES = ['major', 'minor', 'dorian', 'phrygian', 'lydian', 'mixolydian', 'locrian', 'harmonic_minor'] as const;
export type KeyMode = (typeof KEY_MODES)[number];

let steps: Record<KeyMode, number[]> | null = null;
/** Scale steps per mode, from the shared vocabulary (Core spec §4.5, §5.4); read once, on first use. */
function modeSteps(): Record<KeyMode, number[]> {
  steps ??= Object.fromEntries(
    KEY_MODES.map((id) => {
      const mode = vocabulary().modes[id];
      if (!mode) throw new Error(`The vocabulary has no mode "${id}"`);
      return [id, mode.intervals];
    }),
  ) as Record<KeyMode, number[]>;
  return steps;
}

export interface ModeEvidence {
  /** Duration-weighted pitch classes of the harmony voices. */
  pcs: ArrayLike<number>;
  /** Lowest sounding pitch class per beat. */
  bass: ArrayLike<number>;
  /** Chord root per beat. */
  roots: ArrayLike<number>;
  /** Chord root (or bass note) on the first beat of each phrase: where a loop starts is usually home. */
  phrase: ArrayLike<number>;
}

export interface ModeCandidate {
  tonicPc: number;
  mode: KeyMode;
  score: number;
  confidence: number;
  /** Whether the mode has a major or a minor third, for a key signature. */
  majorMinor: 'major' | 'minor';
}

/** Common modes first when the evidence is level: major and minor, then dorian and mixolydian; locrian last. */
const MODE_PRIOR: Partial<Record<KeyMode, number>> = { major: 0.02, minor: 0.02, harmonic_minor: 0.005, phrygian: -0.01, lydian: -0.015, locrian: -0.03 };

function profile(tonic: number, mode: KeyMode): number[] {
  const steps = modeSteps()[mode];
  const p = new Array(12).fill(0.5);
  for (const s of steps) p[(tonic + s) % 12] = 2.5;
  p[tonic] = 6;
  const fifth = steps.includes(7) ? 7 : 6;
  p[(tonic + fifth) % 12] = 4.5;
  const third = steps.includes(4) ? 4 : 3;
  p[(tonic + third) % 12] = 4;
  return p;
}

function correlate(a: ArrayLike<number>, b: number[]): number {
  let ma = 0, mb = 0;
  for (let i = 0; i < 12; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= 12;
  mb /= 12;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < 12; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return da && db ? num / Math.sqrt(da * db) : 0;
}

const sum = (a: ArrayLike<number>) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i];
  return s;
};

/** Best and runner-up key with mode; null when fewer than two pitch classes sound (nothing to tell a key by). */
export function detectMode(ev: ModeEvidence): [ModeCandidate, ModeCandidate] | null {
  const total = sum(ev.pcs);
  if (total <= 0) return null;
  let distinct = 0;
  for (let i = 0; i < 12; i++) if (ev.pcs[i] / total > 0.02) distinct++;
  if (distinct < 2) return null;
  const ks = detectKey(Array.from(ev.pcs))[0];
  const ksTonic = ((ks.mode === 'major' ? ks.fifths * 7 : ks.fifths * 7 + 9) % 12 + 12) % 12;
  const weights = [0.45, sum(ev.bass) > 0 ? 0.2 : 0, sum(ev.roots) > 0 ? 0.15 : 0, sum(ev.phrase) > 0 ? 0.25 : 0];
  const wsum = weights[0] + weights[1] + weights[2] + weights[3];
  const all: ModeCandidate[] = [];
  for (let tonic = 0; tonic < 12; tonic++) {
    for (const mode of KEY_MODES) {
      const p = profile(tonic, mode);
      let score = weights[0] * correlate(ev.pcs, p);
      if (weights[1]) score += weights[1] * correlate(ev.bass, p);
      if (weights[2]) score += weights[2] * correlate(ev.roots, p);
      if (weights[3]) score += weights[3] * correlate(ev.phrase, p);
      score /= wsum;
      // Notes outside the scale count against a mode however the tonic evidence falls.
      let outside = 0;
      const steps = new Set(modeSteps()[mode].map((s) => (tonic + s) % 12));
      for (let pc = 0; pc < 12; pc++) if (!steps.has(pc)) outside += ev.pcs[pc];
      score -= 0.8 * (outside / total);
      // Prefer the plainer reading when two are equally good: core's major/minor key, then major/minor over modes.
      if (tonic === ksTonic && mode === ks.mode) score += 0.02;
      score += MODE_PRIOR[mode] ?? 0;
      const majorMinor = modeSteps()[mode].includes(4) ? 'major' : 'minor';
      all.push({ tonicPc: tonic, mode, score, confidence: 0, majorMinor });
    }
  }
  all.sort((a, b) => b.score - a.score);
  const [best, second] = all;
  const fit = Math.max(0, best.score);
  const margin = best.score - second.score;
  const conf = (s: number, m: number) => Math.max(0, Math.min(1, (0.35 + 6 * m) * Math.min(1, s * 1.2) * Math.min(1, distinct / 6)));
  return [
    { ...best, confidence: conf(fit, margin) },
    { ...second, confidence: conf(Math.max(0, second.score), 0) },
  ];
}
