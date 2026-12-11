/** Timing operations: quantize, set tempo and scale tempo (proposal §7, Timing). */
import { isSmpte, pairNotes, ppqOf, tempoMap } from '../notes';
import type { MidiFileModel, Operation, TEvent } from '../types';
import { Editor, clone, noteInScope, num, perFile, plural, result, str } from './util';

/** Grid step in quarters per grid name. */
export const GRIDS: Record<string, number> = { '1/4': 1, '1/8': 1 / 2, '1/16': 1 / 4, '1/32': 1 / 8, '1/8T': 1 / 3, '1/16T': 1 / 6 };

/**
 * Nearest grid point to a tick. Swing delays every second point of a pair: with swing s (50–75 %) the pair of two
 * grid steps splits s : 100 − s. Grid points count from tick 0.
 */
export function snap(tick: number, step: number, swing: number): number {
  if (swing === 50) return Math.round(tick / step) * step;
  const pair = 2 * step;
  const p = Math.floor(tick / pair) * pair;
  const candidates = [p, p + (pair * swing) / 100, p + pair];
  return candidates.reduce((best, c) => (Math.abs(c - tick) < Math.abs(best - tick) ? c : best));
}

export const quantize: Operation = {
  id: 'quantize',
  name: 'Quantize',
  group: 'timing',
  description: 'Pull notes toward a grid, fully or partly, with optional swing. Window: only notes this close to a grid line move.',
  options: [
    { key: 'grid', label: 'Grid', type: 'select', choices: Object.keys(GRIDS).map((g) => [g, g.replace('T', ' triplet')] as [string, string]) },
    { key: 'strength', label: 'Strength', type: 'number', min: 0, max: 100, step: 1, unit: '%' },
    { key: 'swing', label: 'Swing', type: 'number', min: 50, max: 75, step: 1, unit: '%' },
    { key: 'ends', label: 'Move', type: 'select', choices: [['start', 'Start only (keep length)'], ['both', 'Start and end']] },
    { key: 'window', label: 'Window', type: 'number', min: 0, max: 100, step: 1, unit: '%' },
  ],
  defaults: { grid: '1/16', strength: 100, swing: 50, ends: 'start', window: 100 },
  scoped: true,
  apply: perFile(({ name, file }, o, scope) => {
    const step = ppqOf(file) * GRIDS[str(o, 'grid')];
    const strength = num(o, 'strength') / 100;
    const triplet = str(o, 'grid').endsWith('T');
    const swing = triplet ? 50 : num(o, 'swing');
    // Window as a share of half a grid step: 100 % reaches every note, 0 % only notes already on the grid.
    const reach = (num(o, 'window') / 100) * (step / 2);
    const warnings = triplet && num(o, 'swing') !== 50 ? ['Swing does not apply to a triplet grid and was left out.'] : [];
    const ed = new Editor(file);
    let moved = 0;
    if (strength > 0)
      for (const n of pairNotes(file)) {
        if (!noteInScope(scope, n)) continue;
        const target = snap(n.start, step, swing);
        if (Math.abs(target - n.start) > reach + 1e-9) continue;
        const start = Math.round(n.start + (target - n.start) * strength);
        let end = n.end + (start - n.start);
        if (str(o, 'ends') === 'both' && n.off) {
          let tEnd = snap(n.end, step, swing);
          // A note shorter than half a step would vanish; it keeps one grid step instead.
          if (tEnd <= target) tEnd = target + step;
          end = Math.max(start + 1, Math.round(n.end + (tEnd - n.end) * strength));
        }
        if (start === n.start && end === n.end) continue;
        ed.setTick(n.on, start);
        if (n.off) ed.setTick(n.off, end);
        moved++;
      }
    return result([{ name, file: ed.done() }], moved, moved ? `${plural(moved, 'note')} moved` : 'No notes moved', warnings);
  }),
};

export const tempoEvent = (tick: number, bpm: number): TEvent => ({ tick, ev: { meta: true, type: 'setTempo', microsecondsPerBeat: Math.round(60e6 / bpm) } });

/** Where a new event at tick 0 goes in the first track: after the leading name and sequence number. */
export function headIndex(file: MidiFileModel): number {
  const evs = file.tracks[0].events;
  let i = 0;
  while (i < evs.length && evs[i].tick === 0 && (evs[i].ev.type === 'trackName' || evs[i].ev.type === 'sequenceNumber')) i++;
  return i;
}

export const setTempo: Operation = {
  id: 'setTempo',
  name: 'Set tempo',
  group: 'timing',
  description: 'Replace every tempo change with one tempo for the whole file. Notes stay on their beats.',
  options: [{ key: 'bpm', label: 'Tempo', type: 'number', min: 20, max: 300, step: 0.1, unit: 'BPM' }],
  defaults: { bpm: 120 },
  scoped: false,
  apply: perFile(({ name, file }, o) => {
    const bpm = num(o, 'bpm');
    const before = tempoMap(file);
    const out = clone(file);
    let removed = 0;
    for (const t of out.tracks) {
      const n = t.events.length;
      t.events = t.events.filter((e) => e.ev.type !== 'setTempo');
      removed += n - t.events.length;
    }
    out.tracks[0].events.splice(headIndex(out), 0, tempoEvent(0, bpm));
    const same = before.length === 1 && removed === 1 && Math.round(60e6 / bpm) === before[0].usPerBeat;
    const warnings = isSmpte(file) ? ['This file counts time in SMPTE frames, so tempo does not change how it plays.'] : [];
    const replaced = removed > 1 ? ` (${plural(removed, 'tempo change')} replaced)` : '';
    return result([{ name, file: out }], same ? 0 : 1, same ? `Tempo was already ${bpm} BPM` : `Tempo set to ${bpm} BPM${replaced}`, warnings);
  }),
};

export const scaleTempo: Operation = {
  id: 'scaleTempo',
  name: 'Scale tempo',
  group: 'timing',
  description: 'Make the whole file faster or slower by a percentage, keeping its tempo changes.',
  options: [{ key: 'percent', label: 'Tempo', type: 'number', min: 25, max: 400, step: 1, unit: '%' }],
  defaults: { percent: 100 },
  scoped: false,
  apply: perFile(({ name, file }, o) => {
    const f = num(o, 'percent') / 100;
    const out = clone(file);
    let changed = 0;
    for (const t of out.tracks)
      for (const e of t.events)
        if (e.ev.type === 'setTempo') {
          const us = Math.min(0xffffff, Math.max(1, Math.round(e.ev.microsecondsPerBeat / f)));
          if (us !== e.ev.microsecondsPerBeat) changed++;
          e.ev.microsecondsPerBeat = us;
        }
    const has = out.tracks.some((t) => t.events.some((e) => e.ev.type === 'setTempo'));
    if (!has && f !== 1) {
      out.tracks[0].events.splice(headIndex(out), 0, tempoEvent(0, 120 * f));
      changed = 1;
    }
    return result([{ name, file: out }], changed, changed ? `Tempo scaled to ${num(o, 'percent')} % (${plural(changed, 'tempo change')})` : 'Tempo unchanged');
  }),
};
