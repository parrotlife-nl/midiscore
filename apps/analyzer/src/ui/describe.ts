/**
 * "Describe it" (proposal §8): one line in musician language, rule-based, built from fragments. Each fragment comes
 * from one detection and carries its confidence; it is said only at or above its threshold, so the line says less
 * rather than something wrong. Pure: a snapshot in, fragments out.
 */
import type { GrooveVoice, Snapshot, VoiceTiming } from '../engine';
import { pretty } from './format';

export type FragmentId = 'kick' | 'hats' | 'swing' | 'backbeat' | 'bass' | 'key' | 'progression' | 'loop' | 'density' | 'meter' | 'tempo';

export interface Fragment {
  id: FragmentId;
  /** What was detected, for the detailed view ("Kick pattern"). */
  label: string;
  /** The words for the line; null when there is nothing to say (not played, not detected). */
  text: string | null;
  /** 0–1. */
  confidence: number;
  threshold: number;
  shown: boolean;
  /** Why a fragment is held back, in a few words. */
  reason: string | null;
}

/** Thresholds per fragment: a wrong word costs more than a missing one. */
export const THRESHOLDS: Record<FragmentId, number> = {
  kick: 0.6,
  hats: 0.6,
  swing: 0.6,
  backbeat: 0.6,
  bass: 0.6,
  key: 0.5,
  progression: 0.6,
  loop: 0.6,
  density: 0.6,
  meter: 0.6,
  tempo: 0.5,
};

/** Swing at or below this % reads as straight (the engine's own straight band is ±2 %). */
const STRAIGHT_PCT = 52;
/** A bass this close to the grid (ms) is "on the grid". */
const ON_GRID_MS = 3;
/** Notes a voice needs before its timing is described. */
const ENOUGH_NOTES = 16;
/** A step counts as part of the pattern when it is hit in at least this share of the bars. */
const STEP_SHARE = 0.5;
/** A voice is the bass when at least this share of its notes lies below MIDI 48 ... */
const BASS_SHARE = 0.6;
/** ... and no more notes than this sound at once: a legato bass overlaps the next note briefly, a pad or chords do not stop at 2. */
const BASS_POLYPHONY = 2;
/** Complete bars the density needs before a change is described. */
const DENSITY_BARS = 4;
/** A change in notes per bar is clear from this share of the busier half on. */
const DENSITY_CHANGE = 0.3;

const KICKS = new Set([35, 36]);
const HATS = new Set([42, 44, 46]);
const SNARES = new Set([38, 40]);
const CLAPS = new Set([39]);

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** One drum family summed over its notes: hits per step. */
function family(voices: GrooveVoice[], notes: Set<number>, steps: number): number[] | null {
  const vs = voices.filter((v) => notes.has(v.note));
  if (!vs.length) return null;
  const hits = new Array(steps).fill(0);
  for (const v of vs) v.hits.forEach((h, i) => (hits[i] += h));
  return hits;
}

/** Bars the groove covers: the most hits any drum has on one step (a step is hit at most once a bar). */
const grooveBars = (voices: GrooveVoice[]) => Math.max(0, ...voices.flatMap((v) => v.hits));

const total = (hits: number[]) => hits.reduce((a, b) => a + b, 0);
/** Steps hit in at least half the bars. */
const pattern = (hits: number[], bars: number) => hits.map((h, i) => (h >= bars * STEP_SHARE ? i : -1)).filter((i) => i >= 0);
/** Share of the hits that fall on the given steps. */
const shareOn = (hits: number[], steps: number[]) => (total(hits) ? steps.reduce((a, s) => a + hits[s], 0) / total(hits) : 0);
/** How much of the evidence there is: a pattern seen in 2 bars or more is fully there. */
const evidence = (bars: number) => clamp01(bars / 2);

/** Beat numbers as words: "1", "2 and 4", "1, 3 and 4". */
const beatList = (n: number[]) => (n.length === 1 ? `${n[0]}` : `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`);

const sameSet = (a: number[], b: number[]) => a.length === b.length && a.every((x) => b.includes(x));

function make(id: FragmentId, label: string, text: string | null, confidence: number, missing: string): Fragment {
  const threshold = THRESHOLDS[id];
  const c = text === null ? 0 : clamp01(confidence);
  const shown = text !== null && c >= threshold;
  return { id, label, text, confidence: c, threshold, shown, reason: shown ? null : text === null ? missing : `not sure enough (${Math.round(c * 100)} %, needs ${Math.round(threshold * 100)} %)` };
}

function kick(s: Snapshot, bars: number): Fragment {
  const label = 'Kick pattern';
  const { steps, beats } = s.groove;
  const hits = family(s.groove.voices, KICKS, steps);
  if (!hits || !bars) return make('kick', label, null, 0, 'no kick drum');
  const on = pattern(hits, bars);
  const ev = evidence(bars);
  const fourFour = steps === 16 && sameSet(beats, [0, 4, 8, 12]);
  // Four on the floor: every beat, nothing much in between.
  if (beats.every((b) => on.includes(b)) && on.length === beats.length) {
    const consistency = Math.min(...beats.map((b) => hits[b] / bars));
    return make('kick', label, beats.length === 4 ? 'four-on-the-floor kick' : 'kick on every beat', ev * consistency * shareOn(hits, beats), '');
  }
  // Half-time: kick on 1 only, with the snare or clap on 3.
  const back = family(s.groove.voices, new Set([...SNARES, ...CLAPS]), steps);
  if (fourFour && sameSet(on, [0]) && back && sameSet(pattern(back, bars), [8])) return make('kick', label, 'half-time kick', ev * (hits[0] / bars) * shareOn(hits, [0]), '');
  if (on.length && on.every((i) => beats.includes(i))) return make('kick', label, `kick on ${beatList(on.map((i) => beats.indexOf(i) + 1))}`, ev * shareOn(hits, on), '');
  // Broken: off the beat, but repeating — the pattern steps hold most hits.
  const offBeat = on.some((i) => !beats.includes(i));
  return make('kick', label, offBeat ? 'broken kick' : null, ev * shareOn(hits, on), 'no kick pattern that repeats');
}

/**
 * Steps halfway between the beats. Only when the beats are evenly spaced: in 7/8 grouped 2+2+3 there is no single
 * offbeat, so "offbeat hats" would be a guess.
 */
function offbeatSteps(beats: number[], steps: number): number[] | null {
  if (!beats.length) return null;
  const gaps = beats.map((b, i) => (i + 1 < beats.length ? beats[i + 1] : beats[0] + steps) - b);
  const gap = gaps[0];
  if (gap % 2 || gaps.some((g) => g !== gap)) return null;
  return beats.map((b) => b + gap / 2);
}

function hats(s: Snapshot, bars: number): Fragment {
  const label = 'Hat placement';
  const { steps } = s.groove;
  const hits = family(s.groove.voices, HATS, steps);
  if (!hits || !bars) return make('hats', label, null, 0, 'no hi-hats');
  const on = pattern(hits, bars);
  const ev = evidence(bars);
  const { beats } = s.groove;
  const all = Array.from({ length: steps }, (_, i) => i);
  const eighths = all.filter((i) => i % 2 === 0);
  const offbeats = offbeatSteps(beats, steps);
  let text: string | null = null;
  let fit = 0;
  if (sameSet(on, all)) [text, fit] = ['16th hats', 1];
  else if (sameSet(on, eighths)) [text, fit] = ['8th hats', shareOn(hits, eighths)];
  else if (offbeats && sameSet(on, offbeats)) [text, fit] = ['offbeat hats', shareOn(hits, offbeats)];
  else if (on.length && on.every((i) => beats.includes(i))) [text, fit] = ['hats on the beat', shareOn(hits, on)];
  return make('hats', label, text, ev * fit, 'hats in no common placement');
}

/** Swing of the hats, or of the most-played voice that swings when there are no hats. */
function swing(s: Snapshot): Fragment {
  const label = 'Swing';
  const rows: VoiceTiming[] = s.timing.drumNotes?.filter((r) => r.note !== undefined && HATS.has(r.note)) ?? [];
  const pick = (list: VoiceTiming[]) => list.filter((r) => r.swingPct !== null).sort((a, b) => b.notes - a.notes)[0];
  const row = pick(rows) ?? pick(s.timing.voices);
  if (!row || row.swingPct === null) return make('swing', label, null, 0, 'too few notes to judge swing');
  if (!s.grid) return make('swing', label, null, 0, 'no beat grid yet');
  const pctV = Math.round(row.swingPct);
  const isHats = rows.includes(row);
  const grid = row.swingGrid ?? '16th';
  // The off note moves (swing − 50) % of the pair; within the timing spread that move is noise, not swing.
  const quarterMs = s.grid.beatMs * (s.meter?.unit === 8 ? 2 : 1);
  const pairMs = grid === '8th' ? quarterMs : quarterMs / 2;
  const shiftMs = ((row.swingPct - 50) / 100) * pairMs;
  const straight = pctV <= STRAIGHT_PCT;
  if (!straight && row.spreadMs !== null && shiftMs <= row.spreadMs) {
    return make('swing', label, null, 0, `${Math.round(shiftMs)} ms of swing is within the ${Math.round(row.spreadMs)} ms timing spread`);
  }
  const amount = `${pctV} % ${grid} swing`;
  const text = isHats ? (straight ? 'straight hats' : `${amount} on the hats`) : straight ? 'straight feel' : `${amount} feel`;
  // A loose spread makes any swing figure a weak description of the feel.
  const steady = row.spread?.verdict === 'loose' ? 0.5 : 1;
  return make('swing', label, text, clamp01(row.notes / (ENOUGH_NOTES * 2)) * steady, '');
}

function backbeat(s: Snapshot, bars: number): Fragment {
  const label = 'Snare or clap';
  const { steps, beats } = s.groove;
  const snare = family(s.groove.voices, SNARES, steps);
  const clap = family(s.groove.voices, CLAPS, steps);
  const [name, hits] = !snare ? ['clap', clap] : !clap ? ['snare', snare] : total(snare) >= total(clap) ? ['snare', snare] : ['clap', clap];
  if (!hits || !bars) return make('backbeat', label, null, 0, 'no snare or clap');
  const on = pattern(hits, bars);
  const ev = evidence(bars);
  const notes = new Set(name === 'snare' ? SNARES : CLAPS);
  const ghosts = (s.timing.drumNotes ?? []).filter((r) => r.note !== undefined && notes.has(r.note)).reduce((a, r) => a + (r.ghosts ?? 0), 0);
  const ghostText = ghosts > 0 ? ` with ${ghosts} ghost note${ghosts === 1 ? '' : 's'}` : '';
  if (on.length && on.every((st) => beats.includes(st))) {
    return make('backbeat', label, `${name} on ${beatList(on.map((st) => beats.indexOf(st) + 1))}${ghostText}`, ev * shareOn(hits, on), '');
  }
  return make('backbeat', label, null, 0, `${name} off the beats, no simple pattern`);
}

/**
 * The bass: the lowest non-drum voice that plays a single line, mostly below MIDI 48. A low pad or a left hand stays
 * below middle C too, but plays chords or sits higher.
 */
function bass(s: Snapshot): Fragment {
  const label = 'Bass timing';
  const drums = new Set(s.voices.filter((v) => v.drums).map((v) => v.voice));
  const low = s.channels.filter((c) => !drums.has(c.voice) && c.high !== null && c.high < 60 && c.polyphony <= BASS_POLYPHONY && (c.lowShare ?? 0) >= BASS_SHARE).sort((a, b) => (a.low ?? 0) + (a.high ?? 0) - ((b.low ?? 0) + (b.high ?? 0)))[0];
  const row = low && s.timing.voices.find((r) => r.voice === low.voice);
  if (!row) return make('bass', label, null, 0, 'no bass voice');
  if (row.offsetMs === null) return make('bass', label, null, 0, "timing can't be told at this precision");
  const ms = Math.round(row.offsetMs);
  const text = Math.abs(row.offsetMs) < ON_GRID_MS ? 'bass on the grid' : ms > 0 ? `bass laid back ${ms} ms` : `bass pushed ${-ms} ms`;
  // A loose spread makes the mean a weak description of where the bass sits.
  const steady = row.spread?.verdict === 'loose' ? 0.5 : 1;
  return make('bass', label, text, clamp01(row.notes / ENOUGH_NOTES) * steady, '');
}

function key(s: Snapshot): Fragment {
  const k = s.key.best;
  return make('key', 'Key', k ? `in ${k.name}` : null, k?.confidence ?? 0, 'no key yet');
}

/**
 * The progression as numerals, one chord per bar as musicians count it (the chord sounding on beat 1; passing chords
 * inside a bar are left out): the bars of the chord cycle, or the last four bars when there is no cycle.
 */
function progression(s: Snapshot): Fragment {
  const label = 'Chord progression';
  const recent = s.chords.recent;
  if (!s.key.best) return make('progression', label, null, 0, 'no key, so no numerals');
  if (recent.length < 2) return make('progression', label, null, 0, 'fewer than two chords');
  const cycle = s.repeats.chordCycleBars;
  const lastBar = recent[recent.length - 1].bar;
  const firstBar = recent[0].bar;
  const n = Math.min(cycle ?? 4, lastBar - firstBar + 1);
  // Start the cycle on a bar the window's first chord started on, so the numerals read in playing order.
  let start = lastBar - n + 1;
  if (cycle) while ((start - firstBar) % cycle !== 0) start++;
  const onBar = (bar: number) => recent.filter((c) => c.bar < bar || (c.bar === bar && c.beat === 1)).pop();
  const bars = Array.from({ length: n }, (_, i) => (start + i > lastBar ? start + i - n : start + i));
  const chords = bars.map(onBar).filter((c, i, all) => c && (i === 0 || c !== all[i - 1]));
  if (chords.length < 2) return make('progression', label, null, 0, 'one chord for the whole stretch');
  const numerals = chords.map((c) => c!.numeral);
  if (numerals.some((x) => x === null)) return make('progression', label, null, 0, 'no numerals');
  const conf = Math.min(s.key.best.confidence, ...chords.map((c) => c!.confidence)) * (cycle ? 1 : 0.8);
  return make('progression', label, `chords ${numerals.map((x) => pretty(x!)).join('–')}`, conf, '');
}

function loop(s: Snapshot): Fragment {
  const r = s.repeats;
  if (!r.loopBars) return make('loop', 'Loop length', null, 0, 'no repeating loop found');
  return make('loop', 'Loop length', `${r.loopBars}-bar loop`, r.identical ?? 0, '');
}

/**
 * Density: notes per bar, every voice together, over the complete bars of the window (the bar now playing is still
 * filling). Said only when the second half is clearly busier or emptier than the first, and the bars agree on it.
 */
function density(s: Snapshot): Fragment {
  const label = 'Density change';
  const wb = s.windowBars;
  if (!wb) return make('density', label, null, 0, 'no bars yet');
  const counts = new Array(Math.max(0, wb.to - wb.from)).fill(0);
  for (const c of s.channels) for (const p of c.notesByBar) if (p.bar >= wb.from && p.bar < wb.to) counts[p.bar - wb.from] += p.notes;
  if (counts.length < DENSITY_BARS) return make('density', label, null, 0, `fewer than ${DENSITY_BARS} complete bars`);
  const half = Math.floor(counts.length / 2);
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const a = mean(counts.slice(0, half));
  const b = mean(counts.slice(counts.length - half));
  const change = Math.abs(b - a) / Math.max(a, b, 1);
  if (change < DENSITY_CHANGE) return make('density', label, null, 0, 'no clear change in notes per bar');
  // How well a straight line through the bars explains them: a steady rise or a step up agree; a lone busy bar does not.
  const xs = counts.map((_, i) => i);
  const mx = mean(xs);
  const my = mean(counts);
  const sxy = counts.reduce((acc, y, i) => acc + (i - mx) * (y - my), 0);
  const sxx = xs.reduce((acc, x) => acc + (x - mx) ** 2, 0);
  const syy = counts.reduce((acc, y) => acc + (y - my) ** 2, 0);
  const r = syy ? Math.abs(sxy) / Math.sqrt(sxx * syy) : 0;
  const words = `${Math.round(a)} to ${Math.round(b)} notes a bar`;
  return make('density', label, b > a ? `getting busier (${words})` : `thinning out (${words})`, r * clamp01(counts.length / (DENSITY_BARS * 2)), '');
}

function meter(s: Snapshot): Fragment {
  const m = s.meter;
  if (!m) return make('meter', 'Meter', null, 0, 'no beat grid yet');
  if (m.count === 4 && m.unit === 4) return { ...make('meter', 'Meter', '4/4', m.confidence, ''), shown: false, reason: '4/4 goes without saying' };
  return make('meter', 'Meter', `in ${m.count}/${m.unit}${m.grouping ? ` (${m.grouping.join('+')})` : ''}`, m.confidence, '');
}

function tempo(s: Snapshot): Fragment {
  const t = s.tempo;
  if (t.bpm === null || t.source === 'none') return make('tempo', 'Tempo source', null, 0, 'no tempo yet');
  const bpm = Math.round(t.bpm);
  return make('tempo', 'Tempo source', t.source === 'clock' ? `${bpm} BPM from MIDI clock` : `about ${bpm} BPM, estimated from the notes`, t.confidence, '');
}

/** Every fragment in line order, shown or not. */
export function describe(s: Snapshot): Fragment[] {
  const bars = grooveBars(s.groove.voices);
  return [kick(s, bars), hats(s, bars), swing(s), backbeat(s, bars), bass(s), progression(s), key(s), loop(s), density(s), meter(s), tempo(s)];
}

/** The line: shown fragments joined, a progression and its key as one phrase ("chords i–VI–III–VII in A minor"). */
export function line(fragments: Fragment[]): string {
  const on = new Map(fragments.filter((f) => f.shown).map((f) => [f.id, f.text!]));
  const parts: string[] = [];
  const hatSwing = on.get('swing')?.match(/^(straight) hats$|^(.*) on the hats$/);
  for (const f of fragments) {
    const text = on.get(f.id);
    if (text === undefined) continue;
    if (f.id === 'key' && on.has('progression')) continue;
    if (f.id === 'swing' && hatSwing && on.has('hats')) continue;
    if (f.id === 'progression' && on.has('key')) parts.push(`${text} ${on.get('key')}`);
    // The hats' swing goes with the hats: "straight 16th hats", "16th hats with 58 % 16th swing".
    else if (f.id === 'hats' && hatSwing) parts.push(hatSwing[1] ? `straight ${text}` : `${text} with ${hatSwing[2]}`);
    else parts.push(text);
  }
  if (!parts.length) return '';
  const s = parts.join(', ');
  return `${s[0].toUpperCase()}${s.slice(1)}.`;
}
