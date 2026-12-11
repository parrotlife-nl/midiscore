/** Device awareness (proposal §9, §16 device checks) with the real resolved profiles from profiles/. */
import { generalMidi, writeMidiFile } from '@miditools/core';
import { describe, expect, test } from 'vitest';
import type { DeviceProfile, ProfileLoader } from '@miditools/core';
import { ProfileCache, stepDevices } from '../src/devices';
import { pairNotes } from '../src/notes';
import { runStep } from '../src/ops';
import { deviceFindings, nearNote } from '../src/ops/device';
import { bindVariables, variables } from '../src/recipes/recipe';
import { runBatch, runRecipe } from '../src/recipes/run';
import { STARTERS } from '../src/recipes/starters';
import type { MidiFileModel, NamedFile, OpContext, Recipe, Step, TEvent } from '../src/types';
import { meter, named, note, tempo } from './helpers';
import { byId, ctx, noSeqCtx, withoutSequencer } from './profiles';

const conductor = (): TEvent[] => [named('Tempo'), tempo(0, 120), meter(0, 4, 4)];
function file(tracks: TEvent[][], end = 1920): NamedFile {
  const sort = (evs: TEvent[]) => evs.map((e, i) => ({ e, i })).sort((a, b) => a.e.tick - b.e.tick || a.i - b.i).map((x) => x.e);
  return { name: 'song', file: { format: 1, division: { ppq: 480 }, tracks: [conductor(), ...tracks].map((t) => ({ events: sort(t), end })), chunks: [] } };
}
const track = (name: string, ch: number, list: [t: number, len: number, p: number][]) => [named(name), ...list.flatMap(([t, len, p]) => note(t, len, ch, p))];
const pitches = (f: MidiFileModel, ti: number) => pairNotes(f).filter((n) => n.track === ti).sort((a, b) => a.start - b.start || a.pitch - b.pitch).map((n) => n.pitch);
const run = (f: NamedFile, step: Step, c: OpContext | undefined = ctx) => runStep([f], step, c);
const fixable = (f: MidiFileModel, p: DeviceProfile) => deviceFindings(f, p).filter((x) => x.fix);

describe('Map to device', () => {
  test('General MIDI to the TR-8S: shared sounds map by voice, a sound the TR-8S lacks is warned and kept', () => {
    const f = file([track('Drums', 9, [[0, 60, 36], [240, 60, 38], [480, 60, 42], [720, 60, 56], [960, 60, 41]])]);
    const r = run(f, { op: 'mapToDevice', device: 'tr8s', from: 'gm', close: false });
    expect(pitches(r.outputs[0].file, 1)).toEqual([36, 38, 42, 56, 41]);
    expect(r.warnings).toEqual(['No sound on the TR-8S for 41 Floor tom, 56 Cowbell: left as they were.']);
    expect(pairNotes(r.outputs[0].file).length).toBe(5); // never dropped
  });

  test('closest sounds stand in for ones the TR-8S lacks, and are named in a warning', () => {
    const f = file([track('Drums', 9, [[0, 60, 36], [240, 60, 38], [480, 60, 42], [720, 60, 56], [960, 60, 41]])]);
    const r = run(f, { op: 'mapToDevice', device: 'tr8s', from: 'gm' });
    expect(pitches(r.outputs[0].file, 1)).toEqual([36, 38, 42, 37, 43]); // cowbell → rim shot, floor tom → low tom
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatch(/^Closest sound used for 41 .*→ 43 .*, 56 .*→ 37 /);
  });

  test('a table change wins over a closest sound', () => {
    const f = file([track('Drums', 9, [[0, 60, 41]])]);
    const r = run(f, { op: 'mapToDevice', device: 'tr8s', from: 'gm', overrides: '41=47' });
    expect(pitches(r.outputs[0].file, 1)).toEqual([47]);
    expect(r.warnings).toEqual([]);
  });

  test('from the TR-8S alternate map to General MIDI: an _alt voice falls back to its base voice', () => {
    const f = file([track('Drums', 9, [[0, 60, 35], [240, 60, 44], [480, 60, 40]])]);
    const r = run(f, { op: 'mapToDevice', device: 'gm', from: 'tr8s' });
    expect(pitches(r.outputs[0].file, 1)).toEqual([36, 42, 38]);
    expect(r.changed).toBe(3);
  });

  test('table changes win over the voices, and non-drum tracks are left alone', () => {
    const f = file([track('Drums', 9, [[0, 60, 40]]), track('Bass', 0, [[0, 240, 40]])]);
    const r = run(f, { op: 'mapToDevice', device: 'tr8s', from: 'gm', overrides: '40=38' });
    expect(pitches(r.outputs[0].file, 1)).toEqual([38]);
    expect(pitches(r.outputs[0].file, 2)).toEqual([40]);
  });

  test('an unknown or unloaded device fails with its id', () => {
    const f = file([track('Drums', 9, [[0, 60, 36]])]);
    expect(() => run(f, { op: 'mapToDevice', device: 'nope' })).toThrow('Device “nope” is unknown or its profile is not loaded.');
    expect(() => runStep([f], { op: 'checkDevice', device: 'tr8s' })).toThrow(/Device “tr8s” is unknown/);
    expect(() => run(f, { op: 'fitToDevice', device: 'Not An Id' })).toThrow(/must be a device profile id/);
  });
});

describe('Check for device', () => {
  test('TR-8S: drum notes with no voice, drums on the wrong channel, no sequencer data; nothing changes', () => {
    const f = file([track('Drums', 0, [[0, 60, 36], [480, 60, 60], [960, 60, 61]])]);
    const r = run(f, { op: 'checkDevice', device: 'tr8snoseq' }, noSeqCtx);
    expect(r.changed).toBe(0);
    expect(r.outputs[0].file).toBe(f.file);
    const ids = r.findings!.map((x) => [x.id, x.count, x.fix?.op ?? null]);
    expect(ids).toEqual([
      ['device-drum-voices', 1, null], // 60 has no TR-8S sound and no General MIDI voice to map from; 61 is the alternate crash
      ['device-channels', 1, 'fitToDevice'],
      ['device-no-sequencer', 0, null],
    ]);
    expect(r.findings![1].detail).toBe('Drums plays on channel 1; the TR-8S listens on channel 10.');
    expect(r.warnings).toHaveLength(3);
  });

  test('TB-3: notes outside 12–84 and chords to a mono part; legato overlaps are slides, not chords', () => {
    const f = file([track('Bass', 1, [[0, 240, 90], [480, 240, 40], [480, 240, 43], [960, 400, 36], [1200, 240, 38]])]);
    const found = deviceFindings(f.file, withoutSequencer('tb3'));
    expect(found.map((x) => [x.id, x.count])).toEqual([['device-range', 1], ['device-mono', 1], ['device-no-sequencer', 0]]);
    expect(found[0].fix).toEqual({ op: 'limitRange', scope: { tracks: [1] }, low: 12, high: 84, mode: 'fold', skipDrums: false });
    expect(found[0].detail).toContain('12–84 (C0–C6)');
  });

  test('minilogue xd: the whole MIDI range plays and four voices are not mono, so only the sequencer note', () => {
    const f = file([track('Keys', 0, [[0, 480, 5], [0, 480, 60], [0, 480, 64], [480, 480, 127]])]);
    expect(deviceFindings(f.file, withoutSequencer('xd')).map((x) => x.id)).toEqual(['device-no-sequencer']);
  });

  test('with sequencer data: timing finer than the step grid and length over the pattern limit', () => {
    const seq: DeviceProfile = { ...byId('tb3'), id: 'tb3seq', sequencer: { step_resolutions: ['16th'], pattern_steps: [1, 16] } };
    const f = file([track('Bass', 0, [[10, 100, 36], [480, 100, 36], [2000, 100, 36]])], 3840);
    const found = deviceFindings(f.file, seq);
    expect(found.map((x) => [x.id, x.count])).toEqual([['device-grid', 2], ['device-pattern-length', 1]]);
    const c: OpContext = { profile: (id) => (id === 'tb3seq' ? seq : undefined) };
    const r = run(f, { op: 'fitToDevice', device: 'tb3seq' }, c);
    expect(r.outputs.map((o) => o.name)).toEqual(['song-bar1', 'song-bar2']);
    expect(r.outputs.every((o) => fixable(o.file, seq).length === 0)).toBe(true);
  });
});

describe('Fit to device', () => {
  test('TR-8S: then check gives no fixable findings; the summary is per part', () => {
    const f = file([track('Drums', 0, [[0, 60, 36], [480, 60, 60]]), track('Lead', 2, [[0, 240, 72]])]);
    const r = run(f, { op: 'fitToDevice', device: 'tr8s' });
    expect(r.summary).toBe('Drums: moved to channel 10');
    expect(fixable(r.outputs[0].file, byId('tr8s'))).toEqual([]);
  });

  test('closest sounds are named; close: false maps exactly; a sound with nothing close stays a problem', () => {
    // The TR-8S plays nothing on GM china 52 or ride bell 53 (in neither of its note maps); cabasa 69 has nothing close.
    const f = file([track('Drums', 9, [[0, 60, 36], [240, 60, 52], [480, 60, 53], [720, 60, 69]])]);
    const r = run(f, { op: 'fitToDevice', device: 'tr8s', only: 'drums' });
    expect(pitches(r.outputs[0].file, 1)).toEqual([36, 49, 51, 69]); // china → crash, ride bell → ride
    expect(r.warnings.find((w) => w.startsWith('Closest sound used for'))).toMatch(/^Closest sound used for 52 .*→ 49 .*, 53 .*→ 51 /);
    expect(r.warnings.find((w) => w.startsWith('No sound on the TR-8S'))).toMatch(/69/);
    const left = deviceFindings(r.outputs[0].file, byId('tr8s')).find((x) => x.id === 'device-drum-voices');
    expect(left?.count).toBe(1);
    expect(left?.fix).toBeUndefined(); // nothing safe to apply: Map to device's table is the way

    const exact = run(f, { op: 'fitToDevice', device: 'tr8s', only: 'drums', close: false });
    expect(pitches(exact.outputs[0].file, 1)).toEqual([36, 52, 53, 69]);
    expect(exact.warnings.some((w) => w.startsWith('Closest sound used for'))).toBe(false);
  });

  test('a closed hi-hat falls back to the pedal hi-hat, then the open one', () => {
    const gm = generalMidi();
    const only = (keep: string[]): DeviceProfile => ({ ...gm, id: 'hats', voices: Object.fromEntries(Object.entries(gm.voices).filter(([k]) => keep.includes(k))) });
    expect(nearNote(gm, only(['hihat_pedal', 'hihat_open']), 42)).toEqual({ note: 44, close: true });
    expect(nearNote(gm, only(['hihat_open']), 42)).toEqual({ note: 46, close: true });
    expect(nearNote(gm, only(['kick']), 42)).toBeNull();
  });

  test('TB-3: then check gives no fixable findings; chords keep their top note', () => {
    const f = file([track('Bass', 0, [[0, 240, 100], [480, 240, 48], [480, 240, 55], [960, 240, 5]])]);
    const r = run(f, { op: 'fitToDevice', device: 'tb3' });
    expect(pitches(r.outputs[0].file, 1)).toEqual([76, 55, 17]);
    expect(r.summary).toBe('Bass: 2 notes folded into 12–84, 1 chord note removed (one note at a time)');
    expect(fixable(r.outputs[0].file, byId('tb3'))).toEqual([]);
  });

  test('each finding’s fix clears that finding', () => {
    const f = file([track('Bass', 1, [[0, 240, 90], [480, 240, 40], [480, 240, 43]])]);
    for (const x of fixable(f.file, byId('tb3'))) {
      const after = run(f, x.fix!).outputs[0].file;
      expect(deviceFindings(after, byId('tb3')).map((y) => y.id)).not.toContain(x.id);
    }
  });
});

describe('device names', () => {
  test('Split per drum voice names files after the device’s sounds when one is given', () => {
    const f = file([track('Drums', 9, [[0, 60, 36], [480, 60, 42]])]);
    expect(run(f, { op: 'splitPerDrumVoice' }).outputs.map((o) => o.name)).toEqual(['song-Bass Drum 1', 'song-Closed Hi-Hat']);
    expect(run(f, { op: 'splitPerDrumVoice', device: 'tr8s' }).outputs.map((o) => o.name)).toEqual(['song-Bass drum', 'song-Closed hi-hat']);
  });
});

describe('device recipes', () => {
  const drums = () => file([track('Drums', 0, [[0, 60, 36], [480, 60, 38]])]);

  test('a starter with device "?" binds the device and runs', () => {
    const s = STARTERS.find((x) => x.name === 'Make it fit device')!;
    expect(variables(s).map((v) => [v.key, v.spec.type])).toEqual([['device', 'device']]);
    const bound = bindVariables(s, { '1.device': 'tr8s' });
    expect(stepDevices(bound.steps)).toEqual(['tr8s']);
    const r = runRecipe(drums(), bound, new Set(), ctx);
    expect(r.error).toBeUndefined();
    expect(pairNotes(r.outputs[0].file).every((n) => n.ch === 9)).toBe(true);
  });

  test('every device starter runs with a device', () => {
    for (const s of STARTERS.filter((x) => variables(x).some((v) => v.spec.type === 'device'))) {
      const bound = bindVariables(s, Object.fromEntries(variables(s).map((v) => [`${v.step}.${v.key}`, 'tr8s'])));
      expect(runRecipe(drums(), bound, new Set(), ctx).error, s.name).toBeUndefined();
    }
  });

  test('a batch loads the profiles its recipe names; an unknown device fails each file clearly', async () => {
    const loader: ProfileLoader = {
      index: () => Promise.reject(new Error('not used')),
      profile: (id) => (id === 'tr8s' ? Promise.resolve(byId('tr8s')) : Promise.reject(new Error(`Could not load ${id}.json (HTTP 404)`))),
    };
    const recipe = (device: string): Recipe => ({ app: 'miditools', kind: 'recipe', schemaVersion: 1, created: '2026-12-11T00:00:00Z', name: 'fit', steps: [{ op: 'fitToDevice', device }] });
    const files = [{ name: 'a.mid', bytes: writeMidiFile(drums().file) }, { name: 'b.mid', bytes: writeMidiFile(drums().file) }];

    const cache = new ProfileCache(loader);
    await cache.ensure(stepDevices(recipe('tr8s').steps));
    const ok = runBatch(files, recipe('tr8s'), { ctx: cache });
    expect(ok.map((r) => [r.ok, r.outputs.map((o) => o.name)])).toEqual([[true, ['a-fit.mid']], [true, ['b-fit.mid']]]);
    expect(ok[0].steps[0].summary).toBe('Drums: moved to channel 10');

    await cache.ensure(['nope']);
    expect(cache.failed.get('nope')).toBe('Could not load nope.json (HTTP 404)');
    const bad = runBatch(files, recipe('nope'), { ctx: cache });
    expect(bad.map((r) => r.error)).toEqual(['Step 1 (Fit to device): Device “nope” is unknown or its profile is not loaded.', 'Step 1 (Fit to device): Device “nope” is unknown or its profile is not loaded.']);
  });
});
