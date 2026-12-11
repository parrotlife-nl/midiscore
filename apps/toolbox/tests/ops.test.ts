/** Operations: properties (proposal §16), purity, scope, conditions, options and the inspector. */
import { describe, expect, test } from 'vitest';
import { summarize } from '../src/inspect/summary';
import { findProblems } from '../src/inspect/problems';
import { barOf, fileLength, meterMap, pairNotes, ticksToSeconds } from '../src/notes';
import { OPERATIONS, getOp, runStep } from '../src/ops';
import type { MidiFileModel, NamedFile, Step } from '../src/types';
import { canon, ev, meter, named, note, noteSet, off, on, sampleFile, tempo } from './helpers';

const run = (f: NamedFile, step: Step) => runStep([f], step);
const only = (f: NamedFile, step: Step) => run(f, step).outputs[0].file;
const file = (tracks: MidiFileModel['tracks'], format: 0 | 1 = 1): NamedFile => ({ name: 'test', file: { format, division: { ppq: 480 }, tracks } });

describe('properties', () => {
  test.each([1, 5, 12, -7, 24])('transpose %i then back gives the original', (n) => {
    const f = sampleFile();
    const there = only(f, { op: 'transpose', semitones: n, skipDrums: false });
    const back = only({ name: 'x', file: there }, { op: 'transpose', semitones: -n, skipDrums: false });
    expect(canon(back)).toEqual(canon(f.file));
  });

  test('split per channel then merge gives the same notes', () => {
    const f = sampleFile();
    const parts = run(f, { op: 'splitPerChannel' }).outputs;
    expect(parts.map((p) => p.name)).toEqual(['sample-ch1', 'sample-ch2', 'sample-ch3', 'sample-ch10']);
    const merged = runStep(parts, { op: 'merge' }).outputs;
    expect(merged).toHaveLength(1);
    expect(noteSet(merged[0].file)).toEqual(noteSet(f.file));
  });

  test('split per track then merge gives the same notes', () => {
    const f = sampleFile();
    const parts = run(f, { op: 'splitPerTrack' }).outputs;
    expect(parts.map((p) => p.name)).toEqual(['sample-Lead', 'sample-Keys', 'sample-Drums']);
    expect(noteSet(runStep(parts, { op: 'merge' }).outputs[0].file)).toEqual(noteSet(f.file));
  });

  test('quantize at 0 % changes nothing', () => {
    const f = sampleFile();
    const r = run(f, { op: 'quantize', grid: '1/16', strength: 0 });
    expect(r.changed).toBe(0);
    expect(r.outputs[0].file).toEqual(f.file);
  });

  test('convert to type 0 and back to type 1 keeps the notes', () => {
    const f = sampleFile();
    const zero = only(f, { op: 'convertType', to: 0 });
    expect(zero.format).toBe(0);
    expect(zero.tracks).toHaveLength(1);
    const one = only({ name: 'x', file: zero }, { op: 'convertType', to: 1 });
    expect(one.tracks).toHaveLength(5); // tempo track + channels 1, 2, 3, 10
    expect(noteSet(one)).toEqual(noteSet(f.file));
  });
});

describe('every operation', () => {
  test.each(OPERATIONS.map((o) => [o.id, o] as const))('%s does not change its input and accepts its defaults', (_, op) => {
    const inputs = [sampleFile(), { ...sampleFile(), name: 'other' }];
    const before = structuredClone(inputs);
    const r = op.apply(op.multiInput ? inputs : [inputs[0]], { ...op.defaults, semitones: 3, percent: 90, strength: 80, from: 1, to: 1 });
    expect(inputs).toEqual(before);
    expect(r.outputs.length).toBeGreaterThan(0);
    expect(typeof r.summary).toBe('string');
    expect(op.name).not.toMatch(/^[a-z]/);
    for (const o of op.options) expect(Object.keys(op.defaults)).toContain(o.key);
  });
});

describe('runStep', () => {
  test('a switched-off step passes the files through', () => {
    const f = sampleFile();
    const r = run(f, { op: 'transpose', semitones: 3, off: true });
    expect(r.outputs[0]).toBe(f);
    expect(r.changed).toBe(0);
  });

  test('an option still asked at run time is refused', () => {
    expect(() => run(sampleFile(), { op: 'transpose', semitones: '?' })).toThrow(/Semitones.*asked when the recipe runs/);
  });

  test('bad values and unknown operations are refused clearly', () => {
    expect(() => run(sampleFile(), { op: 'transpose', semitones: 99 })).toThrow(/between -48 and 48/);
    expect(() => run(sampleFile(), { op: 'quantize', grid: '1/5' })).toThrow(/one of/);
    expect(() => run(sampleFile(), { op: 'removeEvents', types: ['notes'] })).toThrow(/event kinds/);
    expect(() => run(sampleFile(), { op: 'nope' })).toThrow(/Unknown operation/);
  });

  test('a drum-track condition narrows a scoped step to the drums', () => {
    const f = sampleFile();
    const out = only(f, { op: 'velocity', mode: 'set', value: 10, when: { drumTracks: true } });
    const notes = pairNotes(out);
    expect(notes.filter((n) => n.track === 3).every((n) => n.vel === 10)).toBe(true);
    expect(notes.filter((n) => n.track !== 3).some((n) => n.vel === 10)).toBe(false);
  });

  test('a failing condition leaves the file unchanged', () => {
    const f = sampleFile();
    expect(run(f, { op: 'transpose', semitones: 2, when: { longerThanBars: 8 } }).summary).toBe('Skipped: not longer than 8 bars');
    expect(run(f, { op: 'transpose', semitones: 2, when: { channel: 5 } }).outputs[0]).toBe(f);
    expect(pairNotes(only(f, { op: 'transpose', semitones: 2, skipDrums: false, when: { channel: 10 } })).filter((n) => n.ch === 9).map((n) => n.pitch)).toEqual([38, 40, 38, 40, 38, 40, 38, 40]);
  });

  test('scope limits tracks, channels and time range', () => {
    const f = sampleFile();
    const out = only(f, { op: 'transpose', semitones: 1, scope: { tracks: [2], channels: [2], range: [0, 1920] } });
    const moved = pairNotes(out).filter((n, i) => n.pitch !== pairNotes(f.file)[i].pitch);
    expect(moved.map((n) => [n.track, n.ch, n.start])).toEqual([[2, 2, 0]]);
  });

  test('several files: a single-file operation runs on each', () => {
    const r = runStep([sampleFile(), { ...sampleFile(), name: 'b' }], { op: 'transpose', semitones: 1 });
    expect(r.outputs.map((o) => o.name)).toEqual(['sample', 'b']);
    expect(r.summary).toMatch(/^sample: .*; b: /);
  });
});

describe('operations', () => {
  test('transpose drops notes that leave the MIDI range, with a warning', () => {
    const f = file([{ events: [...note(0, 100, 0, 120), ...note(0, 100, 0, 60)], end: 480 }]);
    const r = run(f, { op: 'transpose', semitones: 10 });
    expect(pairNotes(r.outputs[0].file).map((n) => n.pitch)).toEqual([70]);
    expect(r.warnings).toEqual(['1 note fell outside the MIDI range and was dropped.']);
  });

  test('quantize: swing, window, start and end, triplets', () => {
    const f = file([{ events: [...note(130, 50, 0, 60), ...note(250, 100, 0, 62), ...note(475, 10, 0, 64)], end: 960 }]);
    const starts = (s: Step) => pairNotes(only(f, s)).map((n) => [n.start, n.end]);
    // Swing 66 % on 1/16 (120 ticks): pair of 240 splits 158 : 82, so the second 16th sits at 158.
    expect(starts({ op: 'quantize', grid: '1/16', swing: 66 })).toEqual([[158, 208], [240, 340], [480, 490]]);
    // Window 20 % of half a step (12 ticks): only notes within 12 ticks of a line move.
    expect(starts({ op: 'quantize', grid: '1/16', window: 20 })).toEqual([[120, 170], [240, 340], [480, 490]]);
    expect(starts({ op: 'quantize', grid: '1/16', window: 5 })).toEqual([[130, 180], [250, 350], [475, 485]]);
    // Start and end: a note too short for the grid keeps one step.
    expect(starts({ op: 'quantize', grid: '1/16', ends: 'both' })).toEqual([[120, 240], [240, 360], [480, 600]]);
    expect(run(f, { op: 'quantize', grid: '1/8T', swing: 60 }).warnings[0]).toMatch(/triplet/);
  });

  test('velocity modes stay between 1 and 127 and randomise is repeatable', () => {
    const f = file([{ events: [...note(0, 10, 0, 60, 20), ...note(0, 10, 0, 62, 120)], end: 480 }]);
    const vels = (s: Step) => pairNotes(only(f, s)).map((n) => n.vel);
    expect(vels({ op: 'velocity', mode: 'set', value: 64 })).toEqual([64, 64]);
    expect(vels({ op: 'velocity', mode: 'scale', percent: 200 })).toEqual([40, 127]);
    expect(vels({ op: 'velocity', mode: 'compress', target: 80, ratio: 2 })).toEqual([50, 100]);
    const a = vels({ op: 'velocity', mode: 'randomise', amount: 20 });
    expect(a).toEqual(vels({ op: 'velocity', mode: 'randomise', amount: 20 }));
    expect(a.every((v, i) => Math.abs(v - [20, 120][i]) <= 20 && v >= 1 && v <= 127)).toBe(true);
  });

  test('fix overlaps shortens the earlier note', () => {
    const f = file([{ events: [on(0, 0, 60), on(100, 0, 60), off(200, 0, 60), off(300, 0, 60)], end: 480 }]);
    expect(findProblems(f.file).map((p) => p.id)).toEqual(['overlapping-notes']);
    const out = only(f, { op: 'fixOverlaps' });
    expect(pairNotes(out).map((n) => [n.start, n.end])).toEqual([[0, 100], [100, 300]]);
    expect(findProblems(out)).toEqual([]);
  });

  test('remove events in keep-only mode keeps notes, tempo and meter', () => {
    const out = only(sampleFile(), { op: 'removeEvents', mode: 'keep', types: ['cc'] });
    const types = new Set(out.tracks.flatMap((t) => t.events.map((e) => e.ev.type)));
    expect([...types].sort()).toEqual(['controller', 'noteOff', 'noteOn', 'setTempo', 'timeSignature']);
  });

  test('remove empty tracks keeps the first track of a type 1 file', () => {
    const f = file([{ events: [named('Tempo')], end: 0 }, { events: [named('Empty')], end: 0 }, { events: note(0, 10, 0, 60), end: 10 }]);
    expect(findProblems(f.file).map((p) => p.id)).toEqual(['empty-tracks']);
    const r = run(f, { op: 'removeEmptyTracks' });
    expect(r.outputs[0].file.tracks).toHaveLength(2);
    expect(r.summary).toBe('1 empty track removed');
  });

  test('change channel moves whole notes, even across a range edge', () => {
    const f = file([{ events: [...note(0, 960, 0, 60), ev(100, { type: 'controller', channel: 0, controllerType: 1, value: 3 }), ...note(960, 100, 0, 62)], end: 1920 }]);
    const out = only(f, { op: 'changeChannel', from: 1, to: 5, scope: { range: [0, 480] } });
    expect(out.tracks[0].events.map((e) => ('channel' in e.ev ? e.ev.channel : -1))).toEqual([4, 4, 4, 0, 0]);
  });

  test('set tempo and scale tempo', () => {
    const f = sampleFile();
    const set = only(f, { op: 'setTempo', bpm: 90 });
    expect(set.tracks.flatMap((t) => t.events.filter((e) => e.ev.type === 'setTempo'))).toEqual([tempo(0, 90)]);
    expect(canon(set).tracks.slice(1)).toEqual(canon(f.file).tracks.slice(1));
    const scaled = only(f, { op: 'scaleTempo', percent: 200 });
    expect(summarize(scaled, 'x').tempos.map((t) => t.bpm)).toEqual([220, 240]);
  });

  test('merge rescales ticks to the first file’s resolution', () => {
    const a = sampleFile();
    const b: NamedFile = { name: 'b', file: { format: 0, division: { ppq: 96 }, tracks: [{ events: [tempo(0, 60), ...note(96, 48, 3, 50)], end: 192 }] } };
    const r = runStep([a, b], { op: 'merge' });
    const last = r.outputs[0].file.tracks.at(-1)!;
    expect(last.events).toEqual(note(480, 240, 3, 50));
    expect(last.end).toBe(960);
    expect(r.warnings[0]).toMatch(/resolution/);
  });

  test('convert to type 1 splits mixed tracks and moves tempo to the first track', () => {
    const f = file([{ events: [named('T')], end: 0 }, { events: [named('Mix'), tempo(0, 99), ...note(0, 10, 0, 60), ...note(0, 10, 0, 62), ...note(0, 10, 4, 64)], end: 100 }]);
    expect(findProblems(f.file).map((p) => p.id)).toEqual(['mixed-channels', 'tempo-outside-first-track']);
    const out = only(f, { op: 'convertType', to: 1 });
    expect(out.tracks.map((t) => t.events.map((e) => e.ev.type).join(','))).toEqual(['trackName,setTempo', 'trackName,noteOn,noteOn,noteOff,noteOff', 'trackName,noteOn,noteOff']);
    expect(findProblems(out)).toEqual([]);
    expect(only(f, { op: 'moveTempoMap' }).tracks[0].events.map((e) => e.ev.type)).toEqual(['trackName', 'setTempo']);
  });
});

describe('inspector', () => {
  test('summary of the sample file', () => {
    const s = summarize(sampleFile().file, 'sample');
    expect(s).toMatchObject({ format: 1, ppq: 480, notes: 28, bars: 2, tempo: 110, lengthTicks: 3840, duration: '0:04' });
    expect(s.tracks.map((t) => [t.name, t.channels, t.notes])).toEqual([['Tempo', [], 0], ['Lead', [1], 16], ['Keys', [2, 3], 4], ['Drums', [10], 8]]);
    expect(s.tracks[1].events).toMatchObject({ noteOn: 16, noteOff: 16, controller: 1, pitchBend: 1 });
    expect(s.tempos).toEqual([{ tick: 0, bar: 1, bpm: 110 }, { tick: 1920, bar: 2, bpm: 120 }]);
    expect(s.meters).toEqual([{ tick: 0, bar: 1, meter: '4/4' }]);
    expect(s.key).toBeTruthy();
    expect(s.warnings).toEqual([]);
  });

  test('time and bars follow tempo and meter changes', () => {
    const f: MidiFileModel = { format: 1, division: { ppq: 480 }, tracks: [{ events: [tempo(0, 120), meter(0, 3, 4), tempo(960, 60), meter(1440, 6, 8)], end: 1440 + 1440 * 2 }] };
    expect(ticksToSeconds(f, 960)).toBeCloseTo(1);
    expect(ticksToSeconds(f, 1440)).toBeCloseTo(2);
    const m = meterMap(f);
    expect([0, 1439, 1440, 2879, 2880].map((t) => barOf(m, 480, t))).toEqual([1, 1, 2, 2, 3]);
    expect(fileLength(f).bars).toBe(3);
  });

  test('stuck and duplicate notes are found, each with its fix', () => {
    const f = file([{ events: [on(0, 0, 60), ...note(0, 10, 0, 64), ...note(0, 10, 0, 64)], end: 480 }]);
    const p = findProblems(f.file);
    expect(p.map((x) => [x.id, x.count, x.fix?.op])).toEqual([['stuck-notes', 1, 'fixStuckNotes'], ['duplicate-notes', 1, 'removeDuplicates']]);
    let cur: NamedFile = f;
    for (const x of p) cur = run(cur, x.fix!).outputs[0];
    expect(findProblems(cur.file)).toEqual([]);
  });

  test('an SMPTE file is summarised with a warning', () => {
    const f: MidiFileModel = { format: 0, division: { fps: 25, ticksPerFrame: 40 }, tracks: [{ events: note(0, 1000, 0, 60), end: 2000 }] };
    const s = summarize(f, 'smpte');
    expect(s.ppq).toBe(480);
    expect(s.seconds).toBeCloseTo(2);
    expect(s.warnings[0]).toMatch(/SMPTE/);
  });

  test('getOp finds operations by id', () => {
    expect(getOp('quantize')?.name).toBe('Quantize');
    expect(getOp('nope')).toBeUndefined();
  });
});
