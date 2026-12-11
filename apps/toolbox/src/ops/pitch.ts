/** Pitch, length and feel of notes, and drum mapping (proposal §7, Notes and Mapping). */
import { byVoice, isDrumTrack, isSmpte, pairNotes, ppqOf, tempoAt, tempoMap, type Note } from '../notes';
import type { MidiFileModel, Operation } from '../types';
import { drumLabel } from './gmdrums';
import { GRIDS } from './timing';
import { Editor, noteInScope, num, parsePairs, perFile, plural, remapPitches, result, rng, str } from './util';

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** Scales as semitones above the tonic. */
const SCALES: Record<string, [label: string, steps: number[]]> = {
  major: ['major', [0, 2, 4, 5, 7, 9, 11]],
  minor: ['minor', [0, 2, 3, 5, 7, 8, 10]],
  dorian: ['dorian', [0, 2, 3, 5, 7, 9, 10]],
  phrygian: ['phrygian', [0, 1, 3, 5, 7, 8, 10]],
  lydian: ['lydian', [0, 2, 4, 6, 7, 9, 11]],
  mixolydian: ['mixolydian', [0, 2, 4, 5, 7, 9, 10]],
  locrian: ['locrian', [0, 1, 3, 5, 6, 8, 10]],
  harmonicMinor: ['harmonic minor', [0, 2, 3, 5, 7, 8, 11]],
  pentatonicMajor: ['major pentatonic', [0, 2, 4, 7, 9]],
  pentatonicMinor: ['minor pentatonic', [0, 3, 5, 7, 10]],
  blues: ['blues', [0, 3, 5, 6, 7, 10]],
};

const drumTracks = (file: MidiFileModel, on: unknown) => new Set(on ? file.tracks.flatMap((t, i) => (isDrumTrack(t) ? [i] : [])) : []);

/** The nearest pitch in the scale; at equal distance the lower one. */
export function foldPitch(p: number, tonic: number, steps: number[]): number {
  const inScale = (q: number) => q >= 0 && q <= 127 && steps.includes((((q - tonic) % 12) + 12) % 12);
  for (let d = 0; d < 12; d++) {
    if (inScale(p - d)) return p - d;
    if (inScale(p + d)) return p + d;
  }
  return p;
}

export const foldToScale: Operation = {
  id: 'foldToScale',
  name: 'Fold into a key or scale',
  group: 'notes',
  description: 'Move every note outside the scale to the nearest note in it; at equal distance the note goes down.',
  options: [
    { key: 'tonic', label: 'Key', type: 'select', choices: NOTE_NAMES.map((n) => [n, n] as [string, string]) },
    { key: 'scale', label: 'Scale', type: 'select', choices: Object.entries(SCALES).map(([k, [l]]) => [k, l] as [string, string]) },
    { key: 'skipDrums', label: 'Leave drum tracks alone', type: 'boolean' },
  ],
  defaults: { tonic: 'C', scale: 'major', skipDrums: true },
  scoped: true,
  apply: perFile(({ name, file }, o, scope) => {
    const tonic = Math.max(0, NOTE_NAMES.indexOf(str(o, 'tonic')));
    const [label, steps] = SCALES[str(o, 'scale')];
    const r = remapPitches(file, scope, (p) => foldPitch(p, tonic, steps), drumTracks(file, o.skipDrums));
    const key = `${NOTE_NAMES[tonic]} ${label}`;
    return result([{ name, file: r.file }], r.moved, r.moved ? `${plural(r.moved, 'note')} folded into ${key}` : `Every note is already in ${key}`);
  }),
};

export const limitRange: Operation = {
  id: 'limitRange',
  name: 'Limit to a note range',
  group: 'notes',
  description: 'Keep notes between a lowest and highest note (MIDI numbers, 60 = middle C): fold them in by octaves or drop them.',
  options: [
    { key: 'low', label: 'Lowest note', type: 'number', min: 0, max: 127, step: 1 },
    { key: 'high', label: 'Highest note', type: 'number', min: 0, max: 127, step: 1 },
    { key: 'mode', label: 'Notes outside', type: 'select', choices: [['fold', 'Fold in by octaves'], ['drop', 'Drop them']] },
    { key: 'skipDrums', label: 'Leave drum tracks alone', type: 'boolean' },
  ],
  defaults: { low: 36, high: 96, mode: 'fold', skipDrums: true },
  scoped: true,
  apply: perFile(({ name, file }, o, scope) => {
    const low = num(o, 'low');
    const high = num(o, 'high');
    if (low > high) return result([{ name, file: structuredClone(file) }], 0, 'Nothing changed', ['The lowest note is above the highest note.']);
    const fold = str(o, 'mode') === 'fold';
    const to = (p: number): number | null => {
      if (p >= low && p <= high) return p;
      if (!fold) return null;
      let q = p;
      while (q < low) q += 12;
      while (q > high) q -= 12;
      return q >= low ? q : null; // a range under an octave can have no place for this note
    };
    const r = remapPitches(file, scope, to, drumTracks(file, o.skipDrums));
    const warnings = r.dropped ? [`${plural(r.dropped, 'note')} outside ${low}–${high} ${r.dropped === 1 ? 'was' : 'were'} dropped${fold ? ' (the range is too narrow to fold into)' : ''}.`] : [];
    const parts = [r.moved && `${plural(r.moved, 'note')} folded in`, r.dropped && `${plural(r.dropped, 'note')} dropped`].filter(Boolean);
    return result([{ name, file: r.file }], r.moved + r.dropped, parts.join(', ') || `Every note is already within ${low}–${high}`, warnings);
  }),
};

export const remapNote: Operation = {
  id: 'remapNote',
  name: 'Remap one note to another',
  group: 'mapping',
  description: 'Change every note of one number into another, e.g. a kick on 36 to 35 (MIDI numbers, 60 = middle C).',
  options: [
    { key: 'from', label: 'From note', type: 'number', min: 0, max: 127, step: 1 },
    { key: 'to', label: 'To note', type: 'number', min: 0, max: 127, step: 1 },
  ],
  defaults: { from: 36, to: 36 },
  scoped: true,
  apply: perFile(({ name, file }, o, scope) => {
    const from = num(o, 'from');
    const to = num(o, 'to');
    const r = remapPitches(file, scope, (p) => (p === from ? to : p));
    return result([{ name, file: r.file }], r.moved, r.moved ? `${plural(r.moved, 'note')} changed from ${from} to ${to}` : `No notes ${from} to change`);
  }),
};

export const mapDrums: Operation = {
  id: 'mapDrums',
  name: 'Remap drum notes',
  group: 'mapping',
  description:
    'Change drum notes by a table of note numbers. GM names: 35/36 kick, 37 side stick, 38/40 snare, 39 clap, 42 closed hi-hat, 44 pedal hi-hat, 46 open hi-hat, 41–50 toms, 49/57 crash, 51/59 ride. Notes not in the table stay and are listed.',
  options: [
    { key: 'map', label: 'Table: from=to pairs, e.g. 36=35, 38=40, 42=44', type: 'text' },
    { key: 'drumsOnly', label: 'Only drum tracks', type: 'boolean' },
  ],
  defaults: { map: '', drumsOnly: true },
  scoped: true,
  apply: perFile(({ name, file }, o, scope) => {
    const keep = () => structuredClone(file);
    const { pairs, bad } = parsePairs(str(o, 'map'), (n) => Number.isInteger(n) && n >= 0 && n <= 127);
    if (bad !== undefined) return result([{ name, file: keep() }], 0, 'Nothing changed', [`Could not read “${bad}” in the drum table: write pairs of note numbers like 36=35, separated by commas.`]);
    if (!pairs.length) return result([{ name, file: keep() }], 0, 'No drum table given');
    const map = new Map(pairs);
    const skip = new Set(o.drumsOnly ? file.tracks.flatMap((t, i) => (isDrumTrack(t) ? [] : [i])) : []);
    const unmapped = new Set<number>();
    for (const n of pairNotes(file)) if (!skip.has(n.track) && noteInScope(scope, n) && !map.has(n.pitch)) unmapped.add(n.pitch);
    const r = remapPitches(file, scope, (p) => map.get(p) ?? p, skip);
    const warnings = unmapped.size ? [`Not in the table, left as they were: ${[...unmapped].sort((a, b) => a - b).map(drumLabel).join(', ')}.`] : [];
    return result([{ name, file: r.file }], r.moved, r.moved ? `${plural(r.moved, 'drum note')} remapped` : 'No drum notes to remap', warnings);
  }),
};

export const fixLengths: Operation = {
  id: 'fixLengths',
  name: 'Fix note lengths',
  group: 'notes',
  description: 'Legato: each note lasts until the next note on its track and channel. Fixed: every note gets one grid length. Staccato: shorten notes to a share of their length.',
  options: [
    { key: 'mode', label: 'Make notes', type: 'select', choices: [['legato', 'Legato (to the next note)'], ['fixed', 'Fixed length'], ['staccato', 'Staccato (shorter)']] },
    { key: 'grid', label: 'Length (fixed)', type: 'select', choices: Object.keys(GRIDS).map((g) => [g, g.replace('T', ' triplet')] as [string, string]) },
    { key: 'percent', label: 'Keep (staccato)', type: 'number', min: 1, max: 100, step: 1, unit: '%' },
  ],
  defaults: { mode: 'legato', grid: '1/16', percent: 50 },
  scoped: true,
  apply: perFile(({ name, file }, o, scope) => {
    const mode = str(o, 'mode');
    const fixed = Math.round(ppqOf(file) * GRIDS[str(o, 'grid')]);
    const notes = pairNotes(file);
    // Starts per track and channel (legato) and per voice (no note may run into the next of the same pitch).
    const starts = new Map<string, number[]>();
    for (const n of notes) {
      const k = `${n.track}:${n.ch}`;
      if (!starts.has(k)) starts.set(k, []);
      starts.get(k)!.push(n.start);
    }
    for (const s of starts.values()) s.sort((a, b) => a - b);
    const nextSame = new Map<Note, number>();
    for (const g of byVoice(notes)) g.forEach((n, i) => { const m = g.slice(i + 1).find((x) => x.start > n.start); if (m) nextSame.set(n, m.start); });
    const ed = new Editor(file);
    let changed = 0;
    for (const n of notes) {
      if (!n.off || !noteInScope(scope, n)) continue;
      let end =
        mode === 'legato' ? (starts.get(`${n.track}:${n.ch}`)!.find((s) => s > n.start) ?? n.end)
        : mode === 'fixed' ? n.start + fixed
        : n.start + Math.max(1, Math.round(((n.end - n.start) * num(o, 'percent')) / 100));
      end = Math.min(end, nextSame.get(n) ?? Infinity);
      if (end <= n.start || end === n.end) continue;
      ed.setTick(n.off, end);
      changed++;
    }
    return result([{ name, file: ed.done() }], changed, changed ? `${plural(changed, 'note length')} changed` : 'No note lengths changed');
  }),
};

export const humanize: Operation = {
  id: 'humanize',
  name: 'Humanize timing',
  group: 'notes',
  description: 'Move each note a little earlier or later at random, keeping its length. The same settings always give the same result.',
  options: [
    { key: 'amount', label: 'Up to ±', type: 'number', min: 0, max: 200, step: 1 },
    { key: 'unit', label: 'Unit', type: 'select', choices: [['ms', 'milliseconds'], ['ticks', 'ticks']] },
  ],
  defaults: { amount: 10, unit: 'ms', seed: 1 },
  scoped: true,
  apply: perFile(({ name, file }, o, scope) => {
    const amount = num(o, 'amount');
    const rand = rng(num(o, 'seed') || 1);
    const tempos = tempoMap(file);
    const dv = file.division;
    const ticksPerMs = (tick: number) => ('ppq' in dv && !isSmpte(file) ? (ppqOf(file) * 1000) / tempoAt(tempos, tick) : 'fps' in dv ? (dv.fps * dv.ticksPerFrame) / 1000 : 0.96);
    const ed = new Editor(file);
    let moved = 0;
    if (amount > 0)
      for (const n of pairNotes(file)) {
        if (!noteInScope(scope, n)) continue;
        const r = (rand() * 2 - 1) * amount;
        const d = Math.round(str(o, 'unit') === 'ms' ? r * ticksPerMs(n.start) : r);
        const start = Math.max(0, n.start + d);
        if (start === n.start) continue;
        ed.setTick(n.on, start);
        if (n.off) ed.setTick(n.off, n.end + (start - n.start));
        moved++;
      }
    return result([{ name, file: ed.done() }], moved, moved ? `${plural(moved, 'note')} moved by up to ±${amount} ${str(o, 'unit')}` : 'No notes moved');
  }),
};
