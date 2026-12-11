/** History: undo, redo, switching steps off, removing them, splits feeding later steps, failing steps. */
import { describe, expect, test } from 'vitest';
import { History } from '../src/history';
import { pairNotes } from '../src/notes';
import { sampleFile } from './helpers';

const pitches = (h: History) => pairNotes(h.result().outputs[0].file).filter((n) => n.track === 1).map((n) => n.pitch);

describe('History', () => {
  test('undo and redo walk the steps; a new step drops the undone ones', () => {
    const h = new History(sampleFile());
    const base = pitches(h);
    h.push({ op: 'transpose', semitones: 2 });
    h.push({ op: 'transpose', semitones: 3 });
    expect(pitches(h)).toEqual(base.map((p) => p + 5));
    h.undo();
    expect(h.canRedo).toBe(true);
    expect(pitches(h)).toEqual(base.map((p) => p + 2));
    h.redo();
    expect(pitches(h)).toEqual(base.map((p) => p + 5));
    h.undo();
    h.undo();
    expect(h.canUndo).toBe(false);
    expect(h.result().outputs[0]).toBe(h.original);
    h.redo();
    h.push({ op: 'transpose', semitones: 7 });
    expect(h.canRedo).toBe(false);
    expect(h.steps.map((s) => s.semitones)).toEqual([2, 7]);
  });

  test('toggle switches a step off and on; remove takes it out', () => {
    const h = new History(sampleFile());
    const base = pitches(h);
    h.push({ op: 'transpose', semitones: 2 });
    h.push({ op: 'transpose', semitones: 3 });
    h.toggle(0);
    expect(pitches(h)).toEqual(base.map((p) => p + 3));
    expect(h.result().perStep.map((r) => r.summary)[0]).toBe('Switched off');
    h.toggle(0);
    expect(pitches(h)).toEqual(base.map((p) => p + 5));
    h.remove(1);
    expect(h.steps).toHaveLength(1);
    expect(pitches(h)).toEqual(base.map((p) => p + 2));
    expect(() => h.toggle(4)).toThrow(RangeError);
  });

  test('steps after a split apply to every part', () => {
    const h = new History(sampleFile());
    h.push({ op: 'splitPerChannel' });
    h.push({ op: 'velocity', mode: 'set', value: 50 });
    const r = h.result();
    expect(r.outputs).toHaveLength(4);
    expect(r.outputs.every((o) => pairNotes(o.file).every((n) => n.vel === 50))).toBe(true);
  });

  test('a failing step stops the result there with an error', () => {
    const h = new History(sampleFile());
    h.push({ op: 'transpose', semitones: 1 });
    h.push({ op: 'transpose', semitones: '?' });
    const r = h.result();
    expect(r.perStep).toHaveLength(1);
    expect(r.error).toMatch(/^Step 2 \(transpose\): /);
    expect(pairNotes(r.outputs[0].file)[0].pitch).toBe(pairNotes(h.original.file)[0].pitch + 1);
  });

  test('results are cached per prefix and the original is never changed', () => {
    const f = sampleFile();
    const before = structuredClone(f);
    const h = new History(f);
    h.push({ op: 'quantize', grid: '1/8' });
    const first = h.result().outputs;
    h.push({ op: 'transpose', semitones: 1 });
    h.undo();
    expect(h.result().outputs).toBe(first);
    expect(f).toEqual(before);
  });
});
