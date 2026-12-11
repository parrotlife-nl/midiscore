/** Hand edits: note and event edits, addressing after other steps, history and recipes. */
import { describe, expect, test } from 'vitest';
import { applyEdits, type Edit, type Ref } from '../src/edit';
import { History } from '../src/history';
import { pairNotes, type Note } from '../src/notes';
import { recipeFromHistory } from '../src/recipes/recipe';
import type { MidiFileModel } from '../src/types';
import { ev, named, note, roundTrip, sampleFile } from './helpers';

const lead = (f: MidiFileModel): Note[] => pairNotes(f).filter((n) => n.track === 1).sort((a, b) => a.start - b.start);
const ref = (n: Note): Ref => n.on;
const one = (edits: Edit[], f = sampleFile().file) => applyEdits(f, edits);

describe('applyEdits', () => {
  test('moves a note in time and pitch, keeping its length', () => {
    const f = sampleFile().file;
    const n = lead(f)[2];
    const r = one([{ t: 'move', n: ref(n), dt: 120, dp: 3 }], f);
    const m = pairNotes(r.file).find((x) => x.track === 1 && x.start === n.start + 120 && x.pitch === n.pitch + 3);
    expect(m).toBeDefined();
    expect(m!.end - m!.start).toBe(n.end - n.start);
    expect(m!.vel).toBe(n.vel);
    expect(pairNotes(r.file)).toHaveLength(pairNotes(f).length);
    expect(r.summary).toBe('1 note moved');
    expect(pairNotes(roundTrip(r.file))).toHaveLength(pairNotes(f).length);
  });

  test('resizes, sets velocity, deletes and adds', () => {
    const f = sampleFile().file;
    const [a, b, c] = lead(f);
    const r = one([
      { t: 'resize', n: ref(a), end: a.start + 50 },
      { t: 'vel', n: ref(b), vel: 127 },
      { t: 'del', n: ref(c) },
      { t: 'add', track: 1, ch: 0, pitch: 90, vel: 77, start: 3000, end: 3100 },
    ], f);
    const out = lead(r.file);
    expect(out.find((x) => x.start === a.start)!.end).toBe(a.start + 50);
    expect(out.find((x) => x.start === b.start)!.vel).toBe(127);
    expect(out.some((x) => x.start === c.start && x.pitch === c.pitch)).toBe(false);
    expect(out.find((x) => x.pitch === 90)).toMatchObject({ start: 3000, end: 3100, vel: 77, ch: 0 });
    expect(out).toHaveLength(lead(f).length);
    expect(r.summary).toBe('1 note resized, 1 velocity changed, 1 note added, 1 note deleted');
  });

  test('several edits of one note apply in order; values are clamped', () => {
    const f = sampleFile().file;
    const n = lead(f)[0];
    const r = one([{ t: 'move', n: ref(n), dt: -10_000, dp: 200 }, { t: 'vel', n: ref(n), vel: 500 }], f);
    expect(lead(r.file)[0]).toMatchObject({ start: 0, pitch: 127, vel: 127 });
  });

  test('changes and deletes other events, and refuses bad values', () => {
    const f = sampleFile().file;
    const evs = f.tracks[1].events;
    const cc = evs.findIndex((e) => e.ev.type === 'controller');
    const pc = evs.findIndex((e) => e.ev.type === 'programChange');
    const bend = evs.findIndex((e) => e.ev.type === 'pitchBend');
    const tempoAt = f.tracks[0].events.findIndex((e) => e.ev.type === 'setTempo');
    const r = one([
      { t: 'value', e: [1, cc], value: 64 },
      { t: 'value', e: [1, pc], value: 1 },
      { t: 'delEvent', e: [1, bend] },
      { t: 'value', e: [0, tempoAt], value: 90 },
    ], f);
    const out = r.file.tracks[1].events.map((e) => e.ev);
    expect(out.find((e) => e.type === 'controller')).toMatchObject({ value: 64 });
    expect(out.find((e) => e.type === 'programChange')).toMatchObject({ programNumber: 0 });
    expect(out.some((e) => e.type === 'pitchBend')).toBe(false);
    expect(r.file.tracks[0].events.find((e) => e.ev.type === 'setTempo')!.ev).toMatchObject({ microsecondsPerBeat: Math.round(60e6 / 90) });
    expect(one([{ t: 'value', e: [1, cc], value: 300 }], f).warnings[0]).toMatch(/0–127/);
  });

  test('a stuck note gets a note-off when it is given a length', () => {
    const f: MidiFileModel = { format: 0, division: { ppq: 480 }, tracks: [{ events: [named('x'), ev(0, { type: 'noteOn', channel: 0, noteNumber: 60, velocity: 80 })], end: 1920 }], chunks: [] };
    const n = pairNotes(f)[0];
    expect(n.off).toBeUndefined();
    const r = one([{ t: 'resize', n: n.on, end: 480 }], f);
    expect(pairNotes(r.file)[0]).toMatchObject({ start: 0, end: 480 });
    expect(pairNotes(r.file)[0].off).toBeDefined();
  });

  test('an address that no longer points at a note is skipped with a warning', () => {
    const f = sampleFile().file;
    const r = one([{ t: 'vel', n: [1, 0], vel: 10 }], f); // event 0 is the track name
    expect(r.changed).toBe(0);
    expect(r.warnings[0]).toMatch(/no longer match/);
  });
});

describe('hand edits in the history', () => {
  test('edits after a transpose step address the transposed notes', () => {
    const h = new History(sampleFile());
    h.push({ op: 'transpose', semitones: 12 });
    const before = lead(h.result().outputs[0].file);
    const target = before[5];
    h.push({ op: 'edit', edits: [{ t: 'move', n: target.on, dt: 0, dp: 1 }, { t: 'del', n: before[6].on }] });
    const after = lead(h.result().outputs[0].file);
    expect(after).toHaveLength(before.length - 1);
    expect(after.find((x) => x.start === target.start)!.pitch).toBe(target.pitch + 1);
    expect(h.result().perStep[1].summary).toBe('1 note moved, 1 note deleted');
  });

  test('undo, redo and switching a hand edit off', () => {
    const h = new History(sampleFile());
    const n = lead(h.original.file)[0];
    h.push({ op: 'edit', edits: [{ t: 'vel', n: n.on, vel: 5 }] });
    h.push({ op: 'transpose', semitones: 2 });
    expect(lead(h.result().outputs[0].file)[0]).toMatchObject({ vel: 5, pitch: n.pitch + 2 });
    h.toggle(0);
    expect(lead(h.result().outputs[0].file)[0]).toMatchObject({ vel: n.vel, pitch: n.pitch + 2 });
    h.toggle(0);
    h.undo();
    expect(lead(h.result().outputs[0].file)[0]).toMatchObject({ vel: 5, pitch: n.pitch });
    h.redo();
    expect(lead(h.result().outputs[0].file)[0].pitch).toBe(n.pitch + 2);
  });

  test('an edit belongs to one output of a split', () => {
    const h = new History(sampleFile());
    h.push({ op: 'splitPerTrack' });
    const outs = h.result().outputs;
    const k = outs.findIndex((o) => pairNotes(o.file).length > 0);
    const n = pairNotes(outs[k].file)[0];
    h.push({ op: 'edit', file: k, edits: [{ t: 'del', n: n.on }] });
    const next = h.result().outputs;
    expect(pairNotes(next[k].file)).toHaveLength(pairNotes(outs[k].file).length - 1);
    next.forEach((o, i) => i !== k && expect(o).toBe(outs[i]));
  });

  test('recipes leave hand edits out', () => {
    const r = recipeFromHistory([{ op: 'transpose', semitones: 1 }, { op: 'edit', edits: [{ t: 'del', n: [1, 3] }] }, { op: 'quantize' }], 'Mine');
    expect(r.steps.map((s) => s.op)).toEqual(['transpose', 'quantize']);
  });

  test('a moved drum note keeps its channel', () => {
    const f = sampleFile().file;
    f.tracks.push({ events: [named('Kit'), ...note(0, 60, 9, 36)], end: 480 });
    const n = pairNotes(f).find((x) => x.track === 4)!;
    const r = applyEdits(f, [{ t: 'move', n: n.on, dt: 240, dp: 2 }]);
    expect(pairNotes(r.file).find((x) => x.track === 4)).toMatchObject({ ch: 9, pitch: 38, start: 240 });
  });
});
