/** Note operations: transpose, velocity, stuck notes, overlaps and duplicates (proposal §7, Notes). */
import { byVoice, duplicates, isDrumTrack, overlapping, pairNotes, ppqOf, trackEnd } from '../notes';
import type { Operation } from '../types';
import { Editor, inScope, noteInScope, num, perFile, plural, result, str } from './util';

export const transpose: Operation = {
  id: 'transpose',
  name: 'Transpose',
  group: 'notes',
  description: 'Move notes up or down by semitones. Notes pushed outside the MIDI range are dropped.',
  options: [
    { key: 'semitones', label: 'Semitones', type: 'number', min: -48, max: 48, step: 1 },
    { key: 'skipDrums', label: 'Leave drum tracks alone', type: 'boolean' },
  ],
  defaults: { semitones: 0, skipDrums: true },
  scoped: true,
  apply: perFile(({ name, file }, o, scope) => {
    const by = Math.round(num(o, 'semitones'));
    const skip = new Set(o.skipDrums ? file.tracks.flatMap((t, i) => (isDrumTrack(t) ? [i] : [])) : []);
    const ed = new Editor(file);
    let moved = 0;
    let dropped = 0;
    if (by !== 0) {
      for (const n of pairNotes(file)) {
        if (skip.has(n.track) || !noteInScope(scope, n)) continue;
        const p = n.pitch + by;
        if (p < 0 || p > 127) {
          ed.remove(n.on);
          if (n.off) ed.remove(n.off);
          dropped++;
          continue;
        }
        for (const at of n.off ? [n.on, n.off] : [n.on]) (ed.at(at).ev as { noteNumber: number }).noteNumber = p;
        moved++;
      }
      // Polyphonic aftertouch names a note, so it moves with the notes.
      file.tracks.forEach((t, ti) =>
        t.events.forEach((e, i) => {
          if (e.ev.type !== 'noteAftertouch' || skip.has(ti) || !inScope(scope, ti, e.tick, e.ev.channel)) return;
          const p = e.ev.noteNumber + by;
          if (p < 0 || p > 127) ed.remove([ti, i]);
          else (ed.at([ti, i]).ev as { noteNumber: number }).noteNumber = p;
        }),
      );
    }
    const dir = by > 0 ? `up ${plural(by, 'semitone')}` : `down ${plural(-by, 'semitone')}`;
    const warnings = dropped ? [`${plural(dropped, 'note')} fell outside the MIDI range and ${dropped === 1 ? 'was' : 'were'} dropped.`] : [];
    return result([{ name, file: ed.done() }], moved + dropped, moved ? `${plural(moved, 'note')} moved ${dir}` : 'No notes to move', warnings);
  }),
};

/** Small seeded generator, so a "random" step gives the same result every time the history is recomputed. */
function rng(seed: number): () => number {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const velocity: Operation = {
  id: 'velocity',
  name: 'Velocity',
  group: 'notes',
  description: 'Set, scale, compress or randomise how hard notes are played (kept between 1 and 127).',
  options: [
    { key: 'mode', label: 'Change', type: 'select', choices: [['set', 'Set to'], ['scale', 'Scale by'], ['compress', 'Compress toward'], ['randomise', 'Randomise by ±']] },
    { key: 'value', label: 'Velocity (set)', type: 'number', min: 1, max: 127, step: 1 },
    { key: 'percent', label: 'Scale', type: 'number', min: 1, max: 400, step: 1, unit: '%' },
    { key: 'target', label: 'Target (compress)', type: 'number', min: 1, max: 127, step: 1 },
    { key: 'ratio', label: 'Ratio (compress)', type: 'number', min: 1, max: 20, step: 0.5 },
    { key: 'amount', label: 'Amount (randomise)', type: 'number', min: 0, max: 64, step: 1 },
  ],
  defaults: { mode: 'scale', value: 100, percent: 100, target: 80, ratio: 2, amount: 10, seed: 1 },
  scoped: true,
  apply: perFile(({ name, file }, o, scope) => {
    const mode = str(o, 'mode');
    const rand = rng(num(o, 'seed') || 1);
    const f: (v: number) => number =
      mode === 'set' ? () => num(o, 'value')
      : mode === 'scale' ? (v) => (v * num(o, 'percent')) / 100
      : mode === 'compress' ? (v) => num(o, 'target') + (v - num(o, 'target')) / num(o, 'ratio')
      : (v) => v + (rand() * 2 - 1) * num(o, 'amount');
    const ed = new Editor(file);
    let changed = 0;
    for (const n of pairNotes(file)) {
      if (!noteInScope(scope, n)) continue;
      const v = Math.min(127, Math.max(1, Math.round(f(n.vel))));
      if (v === n.vel) continue;
      (ed.at(n.on).ev as { velocity: number }).velocity = v;
      changed++;
    }
    return result([{ name, file: ed.done() }], changed, changed ? `${plural(changed, 'velocity', 'velocities')} changed` : 'No velocities changed');
  }),
};

export const fixStuckNotes: Operation = {
  id: 'fixStuckNotes',
  name: 'Fix stuck notes',
  group: 'notes',
  description: 'Give every note without a note-off one: where the same note starts again, or at the end of its track.',
  options: [],
  defaults: {},
  scoped: true,
  apply: perFile(({ name, file }, _o, scope) => {
    const ed = new Editor(file);
    let fixed = 0;
    for (const g of byVoice(pairNotes(file)))
      g.forEach((n, i) => {
        if (n.off || !noteInScope(scope, n)) return;
        const next = g.slice(i + 1).find((m) => m.start > n.start);
        const end = trackEnd(file.tracks[n.track]);
        const at = next ? next.start : end > n.start ? end : n.start + ppqOf(file);
        ed.insert(n.track, { tick: at, ev: { type: 'noteOff', channel: n.ch, noteNumber: n.pitch, velocity: 0 } });
        ed.file.tracks[n.track].end = Math.max(ed.file.tracks[n.track].end, at);
        fixed++;
      });
    return result([{ name, file: ed.done() }], fixed, fixed ? `${plural(fixed, 'stuck note')} fixed` : 'No stuck notes');
  }),
};

export const fixOverlaps: Operation = {
  id: 'fixOverlaps',
  name: 'Fix overlapping notes',
  group: 'notes',
  description: 'Where a note starts again before the same note has ended, end the earlier one there.',
  options: [],
  defaults: {},
  scoped: true,
  apply: perFile(({ name, file }, _o, scope) => {
    const ed = new Editor(file);
    let fixed = 0;
    for (const [a, b] of overlapping(pairNotes(file))) {
      if (!noteInScope(scope, b)) continue;
      if (a.off) ed.setTick(a.off, b.start);
      else ed.insert(a.track, { tick: b.start, ev: { type: 'noteOff', channel: a.ch, noteNumber: a.pitch, velocity: 0 } });
      fixed++;
    }
    return result([{ name, file: ed.done() }], fixed, fixed ? `${plural(fixed, 'overlapping note')} shortened` : 'No overlapping notes');
  }),
};

export const removeDuplicates: Operation = {
  id: 'removeDuplicates',
  name: 'Remove duplicate notes',
  group: 'notes',
  description: 'Where the same note plays twice at the same moment on the same channel and track, keep the loudest.',
  options: [],
  defaults: {},
  scoped: true,
  apply: perFile(({ name, file }, _o, scope) => {
    const ed = new Editor(file);
    let removed = 0;
    for (const [keep, ...rest] of duplicates(pairNotes(file))) {
      if (!noteInScope(scope, keep)) continue;
      for (const n of rest) {
        ed.remove(n.on);
        if (n.off) ed.remove(n.off);
        removed++;
      }
    }
    return result([{ name, file: ed.done() }], removed, removed ? `${plural(removed, 'duplicate note')} removed` : 'No duplicate notes');
  }),
};
