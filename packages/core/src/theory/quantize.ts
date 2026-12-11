/** Quantization of onsets (proposal §6.4): swing, per-beat grid choice with complexity penalty. */
import { beatTicks, isCompound } from '../model/music';
import type { Bar } from '../timeline/bars';
import { barAt } from '../timeline/bars';
import type { RawNote } from '../timeline/timing';

/** Quantize grid: 'auto' chooses per beat; otherwise 16ths, 8ths, 8th triplets, 32nds or 16th triplets. */
export type GridName = 'auto' | '16' | '8' | '8t' | '32' | '16t';

export const GRID_TICKS: Record<Exclude<GridName, 'auto'>, number> = { '16': 120, '8': 240, '8t': 160, '32': 60, '16t': 80 };
const PENALTY: Record<Exclude<GridName, 'auto'>, number> = { '16': 0, '8': 0, '8t': 1600, '32': 2500, '16t': 3600 };

export const isTriplet = (g: string) => g === '8t' || g === '16t';

/**
 * Swing (§6.4): off-beat 8ths (or 16ths) consistently at 55–70% of the beat. Returns the ratio and the unit
 * (480 = 8th swing, 240 = 16th swing), or null.
 */
export function detectSwing(notes: RawNote[], bars: Bar[]): { ratio: number; unit: number } | null {
  for (const unit of [480, 240]) {
    const offs: number[] = [];
    let straightSub = 0;
    for (const n of notes) {
      if (n.on < -60) continue;
      const bar = bars[barAt(bars, n.on)];
      if (isCompound(bar.meter) || beatTicks(bar.meter) % 480 !== 0) continue;
      const rel = n.on - bar.start;
      const f = (((rel % unit) + unit) % unit) / unit;
      if (f > 0.35 && f < 0.8) offs.push(f);
      else if (unit === 480 && (Math.abs(f - 0.25) < 0.06 || Math.abs(f - 0.83) < 0.04)) straightSub++;
    }
    if (offs.length < 6) continue;
    offs.sort((a, b) => a - b);
    const median = offs[Math.floor(offs.length / 2)];
    const inBand = offs.filter((f) => f >= 0.545 && f <= 0.72).length / offs.length;
    if (median >= 0.55 && median <= 0.7 && inBand >= 0.7 && straightSub < offs.length * 0.2) {
      return { ratio: Math.round(median * 100) / 100, unit };
    }
  }
  return null;
}

/** Write swung material straight: maps positions inside each swing unit. */
export function unswing(tick: number, bars: Bar[], swing: { ratio: number; unit: number }): number {
  const bar = bars[barAt(bars, tick)];
  const rel = tick - bar.start;
  const u = swing.unit;
  const base = Math.floor(rel / u) * u;
  const f = (rel - base) / u;
  const r = swing.ratio;
  const g = f < r ? (f * 0.5) / r : 0.5 + ((f - r) * 0.5) / (1 - r);
  return bar.start + base + g * u;
}

export interface BeatGrid {
  /** absolute start tick of the beat */
  start: number;
  length: number;
  grid: Exclude<GridName, 'auto'>;
}

/** Candidate grids for a beat in a meter. */
function candidates(bar: Bar, forced: GridName): Exclude<GridName, 'auto'>[] {
  const B = beatTicks(bar.meter);
  const ok = (g: Exclude<GridName, 'auto'>) => B % GRID_TICKS[g] === 0 && !(isCompound(bar.meter) && isTriplet(g));
  if (forced !== 'auto') return ok(forced) ? [forced] : ['16'];
  return (['16', '8t', '32', '16t'] as const).filter(ok);
}

/**
 * Choose a grid for every beat of every bar from the onsets of one staff, and return the quantized onset of every note.
 */
export function quantizeOnsets(
  onsets: number[],
  bars: Bar[],
  gridFor: (barIndex: number) => GridName,
): { q: number[]; beats: BeatGrid[] } {
  const H = 60; // window shift: an onset up to half a 16th early belongs to the next beat
  const beats: BeatGrid[] = [];
  for (const bar of bars) {
    const B = beatTicks(bar.meter);
    for (let s = 0; s < bar.length; s += B) beats.push({ start: bar.start + s, length: Math.min(B, bar.length - s), grid: '16' });
  }
  const order = onsets.map((_t, i) => i).sort((a, b) => onsets[a] - onsets[b]);
  const q = new Array<number>(onsets.length);
  let bi = 0;
  let k = 0;
  while (k < order.length) {
    const t = onsets[order[k]];
    while (bi < beats.length - 1 && t >= beats[bi].start + beats[bi].length - H) bi++;
    const beat = beats[bi];
    const group: number[] = [];
    while (k < order.length && (bi === beats.length - 1 || onsets[order[k]] < beat.start + beat.length - H)) group.push(order[k++]);
    const bar = bars[barAt(bars, beat.start)];
    let best: Exclude<GridName, 'auto'> = '16';
    let bestCost = Infinity;
    for (const g of candidates(bar, gridFor(bar.index))) {
      const step = GRID_TICKS[g];
      let cost = PENALTY[g];
      for (const i of group) {
        const d = onsets[i] - (beat.start + Math.round((onsets[i] - beat.start) / step) * step);
        cost += d * d;
      }
      if (cost < bestCost) {
        bestCost = cost;
        best = g;
      }
    }
    beat.grid = best;
    const step = GRID_TICKS[best];
    for (const i of group) {
      const n = Math.round((onsets[i] - beat.start) / step);
      q[i] = beat.start + Math.max(0, Math.min(n, Math.round(beat.length / step))) * step;
    }
  }
  return { q, beats };
}

/** Find the beat containing a tick. */
export function beatAt(beats: BeatGrid[], tick: number): BeatGrid {
  let lo = 0;
  let hi = beats.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (beats[mid].start <= tick) lo = mid;
    else hi = mid - 1;
  }
  return beats[lo];
}

/** Round an end position to the grid of the beat it falls in. */
export function snapToGrid(beats: BeatGrid[], tick: number): number {
  const b = beatAt(beats, tick);
  const step = GRID_TICKS[b.grid];
  return b.start + Math.round((tick - b.start) / step) * step;
}
