/** Recipes: the .mtrecipe envelope, variables, naming, starters, conditions and batch runs. */
import { writeMidiFile } from '@miditools/core';
import { describe, expect, test } from 'vitest';
import { pairNotes } from '../src/notes';
import { bindVariables, outputName, parseRecipe, recipeFromHistory, serializeRecipe, uniqueName, variables } from '../src/recipes/recipe';
import { dryRun, runBatch, runRecipe } from '../src/recipes/run';
import { STARTERS } from '../src/recipes/starters';
import type { Recipe, Step } from '../src/types';
import { sampleFile } from './helpers';

const recipe = (steps: Step[], extra: Partial<Recipe> = {}): Recipe => ({ app: 'miditools', kind: 'recipe', schemaVersion: 1, created: '2026-12-11T10:00:00Z', name: 'Test', steps, ...extra });
const json = (o: unknown) => JSON.stringify(o);
const sampleBytes = () => writeMidiFile(sampleFile().file);

describe('recipe files', () => {
  test('serialize and parse round trip', () => {
    const r = recipe([{ op: 'fixStuckNotes' }, { op: 'quantize', grid: '1/16', strength: 100, when: { drumTracks: true } }, { op: 'transpose', semitones: '?', off: true }], { description: 'd', naming: '{name}-x' });
    expect(parseRecipe(serializeRecipe(r))).toEqual(r);
  });

  test('the envelope is checked; another schema version is refused, not migrated', () => {
    expect(() => parseRecipe('not json')).toThrow(/not valid JSON/);
    expect(() => parseRecipe(json({ ...recipe([]), app: 'other' }))).toThrow(/not a Miditools recipe/);
    expect(() => parseRecipe(json({ ...recipe([]), kind: 'project' }))).toThrow(/not a Miditools recipe/);
    expect(() => parseRecipe(json({ ...recipe([]), schemaVersion: 2 }))).toThrow(/schema version 2; this Toolbox reads version 1 only/);
    expect(() => parseRecipe(json({ ...recipe([]), name: '' }))).toThrow(/no name/);
  });

  test('unknown operations and bad options are refused with the step and the reason', () => {
    expect(() => parseRecipe(json(recipe([{ op: 'fixStuckNotes' }, { op: 'mapToMoon' }])))).toThrow(/^Step 2: the operation “mapToMoon” is unknown/);
    expect(() => parseRecipe(json(recipe([{ op: 'transpose', semitones: 99 }])))).toThrow(/^Step 1 \(Transpose\): .*between -48 and 48/);
    expect(() => parseRecipe(json(recipe([{ op: 'transpose', octaves: 1 }])))).toThrow(/^Step 1 \(Transpose\): Transpose has no option “octaves”/);
    expect(() => parseRecipe(json(recipe([{ op: 'quantize', when: { channel: 17 } }])))).toThrow(/^Step 1 \(Quantize\): .*channel must be 1–16/);
  });

  test('from history: steps copied, switched-off steps kept off', () => {
    const steps: Step[] = [{ op: 'transpose', semitones: 2 }, { op: 'fixOverlaps', off: true }];
    const r = recipeFromHistory(steps, ' Mine ', '', new Date('2026-12-11T10:00:00.123Z'));
    expect(r).toEqual(recipe(steps, { name: 'Mine' }));
    expect(r.steps[0]).not.toBe(steps[0]);
  });
});

describe('variables', () => {
  test('"?" options are listed and bound; a missing value is refused', () => {
    const r = recipe([{ op: 'transpose', semitones: '?' }, { op: 'setTempo', bpm: '?', off: true }]);
    const vs = variables(r);
    expect(vs.map((v) => [v.step, v.key, v.label])).toEqual([[0, 'semitones', 'Transpose: Semitones']]);
    expect(() => runRecipe(sampleFile(), r).error).not.toThrow();
    expect(runRecipe(sampleFile(), r).error).toMatch(/Give a value for Transpose: Semitones/);
    expect(() => bindVariables(r, {})).toThrow(/Give a value/);
    expect(() => bindVariables(r, { '0.semitones': 200 })).toThrow(/between/);
    const b = bindVariables(r, { '0.semitones': 5 });
    expect(b.steps[0].semitones).toBe(5);
    expect(r.steps[0].semitones).toBe('?');
    expect(variables(b)).toEqual([]);
  });
});

describe('output naming', () => {
  test('placeholders, missing parts left out, and never the same name twice', () => {
    const taken = new Set<string>();
    expect(outputName('{name}-{recipe}', { name: 'song', recipe: 'Clean up a DAW export' }, taken)).toBe('song-clean-up-a-daw-export');
    expect(outputName('{name}-ch{channel}', { name: 'song', recipe: 'r', channel: 10 }, taken)).toBe('song-ch10');
    expect(outputName('{name}-ch{channel}', { name: 'song', recipe: 'r' }, taken)).toBe('song');
    expect(outputName('{name}-ch{channel}', { name: 'Song', recipe: 'r', channel: 10 }, taken)).toBe('Song-ch10-2');
    expect(outputName('{name}_{track}_{n}', { name: 'a', recipe: 'r', track: 'Bass', index: 3 }, taken)).toBe('a_Bass_3');
    expect(outputName('{name}', { name: 'song', recipe: 'r' }, taken)).toBe('song-2');
    expect(outputName('{name}', { name: 'song', recipe: 'r' }, taken)).toBe('song-3');
    expect(uniqueName('x', new Set(['x', 'x-2']))).toBe('x-3');
  });
});

describe('starters', () => {
  test('all validate and run on the sample', () => {
    for (const s of STARTERS) {
      expect(() => parseRecipe(serializeRecipe(s))).not.toThrow();
      const bound = bindVariables(s, Object.fromEntries(variables(s).map((v) => [`${v.step}.${v.key}`, v.spec.type === 'device' ? 'gm' : 3])));
      const r = runRecipe(sampleFile(), bound);
      expect(r.error, s.name).toBeUndefined();
      expect(r.outputs.length, s.name).toBeGreaterThan(0);
    }
  });

  test('Split per channel names outputs by channel', () => {
    const r = runRecipe(sampleFile(), STARTERS.find((s) => s.name === 'Split per channel')!);
    expect(r.outputs.map((o) => o.name)).toEqual(['sample-ch1', 'sample-ch2', 'sample-ch3', 'sample-ch10']);
  });
});

describe('running', () => {
  test('conditions are honoured: drum tracks only, and a failed condition is reported as skipped', () => {
    const before = pairNotes(sampleFile().file);
    const r = runRecipe(sampleFile(), recipe([{ op: 'transpose', semitones: 1, skipDrums: false, when: { drumTracks: true } }, { op: 'transpose', semitones: 12, when: { longerThanBars: 100 } }]));
    const after = pairNotes(r.outputs[0].file);
    expect(after.filter((n) => n.ch === 9).map((n) => n.pitch)).toEqual(before.filter((n) => n.ch === 9).map((n) => n.pitch + 1));
    expect(after.filter((n) => n.ch !== 9).map((n) => n.pitch)).toEqual(before.filter((n) => n.ch !== 9).map((n) => n.pitch));
    expect(r.steps[1].skipped).toMatch(/not longer than 100 bars/);
  });

  test('a recipe gives the same result on one file and in a batch', () => {
    const rec = recipe([{ op: 'fixStuckNotes' }, { op: 'transpose', semitones: 2 }, { op: 'splitPerChannel' }], { naming: '{name}-ch{channel}' });
    const one = runRecipe(sampleFile(), rec);
    const other = { ...sampleFile(), name: 'other' };
    const [a, b] = runBatch([{ name: 'sample.mid', bytes: sampleBytes() }, { name: 'other.mid', bytes: writeMidiFile(other.file) }], rec);
    expect(a.ok && b.ok).toBe(true);
    expect(a.outputs.map((o) => o.name)).toEqual(one.outputs.map((o) => `${o.name}.mid`));
    expect(a.outputs.map((o) => o.bytes)).toEqual(one.outputs.map((o) => writeMidiFile(o.file)));
    expect(b.outputs.map((o) => o.name)).toEqual(one.outputs.map((o) => `${o.name.replace('sample', 'other')}.mid`));
  });

  test('names are unique across the batch', () => {
    const reps = runBatch([{ name: 'a.mid', bytes: sampleBytes() }, { name: 'a.midi', bytes: sampleBytes() }], recipe([{ op: 'fixOverlaps' }], { naming: '{name}' }));
    expect(reps.flatMap((r) => r.outputs.map((o) => o.name))).toEqual(['a.mid', 'a-2.mid']);
  });

  test('a failing file is reported and the batch goes on; a dry run writes no bytes', () => {
    const progress: number[] = [];
    const rec = recipe([{ op: 'fixStuckNotes' }]);
    const files = [{ name: 'broken.mid', bytes: new Uint8Array([1, 2, 3, 4]) }, { name: 'sample.mid', bytes: sampleBytes() }];
    const reps = runBatch(files, rec, { onProgress: (d) => progress.push(d) });
    expect(reps[0]).toMatchObject({ name: 'broken.mid', ok: false, outputs: [] });
    expect(reps[0].error).toMatch(/Could not open/);
    expect(reps[1].ok).toBe(true);
    expect(reps[1].outputs[0].bytes?.length).toBeGreaterThan(0);
    expect(progress).toEqual([0, 1, 2]);
    const dry = dryRun(files, rec);
    expect(dry[1].outputs[0].bytes).toBeUndefined();
    expect(dry[1].outputs[0].name).toBe(reps[1].outputs[0].name);
    expect(dry[1].notesBefore).toBe(pairNotes(sampleFile().file).length);
  });

  test('a step that fails stops that file only', () => {
    const rec = recipe([{ op: 'transpose', semitones: 2, when: { longerThanBars: 0 } }, { op: 'transpose', semitones: '?' }]);
    expect(runRecipe(sampleFile(), rec).error).toMatch(/Give a value/);
    const bad = recipe([{ op: 'transpose', semitones: 2 }]);
    bad.steps[0].semitones = 'x';
    const r = runRecipe(sampleFile(), bad);
    expect(r.error).toMatch(/^Step 1 \(Transpose\): .*must be a number/);
    expect(r.outputs).toEqual([]);
  });
});
