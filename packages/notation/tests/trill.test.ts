// @vitest-environment jsdom
import { describe, expect, test } from 'vitest';
import * as F from '../../../tests/fixtures/build';
import { channelsOf, engraver, file } from '../../../tests/helpers';
import { barTicks } from '@miditools/core';
import { scoreToMei } from '../src/engrave/mei';
import { exportMidiNotated } from '../src/export/midi';
import { exportMusicXml } from '../src/musicxml/export';
import { importMusicXml } from '../src/musicxml/import';
import { defaultSettings } from '../src/model/settings';
import type { Event, ScoreModel } from '../src/model/score';
import { perform } from '../src/playback/perform';
import { durTicks } from '../src/transcribe/beams';
import { transcribe } from '../src/transcribe/transcribe';
import { parseMidi } from 'midi-file';

/** `count` alternating notes between a and b from `on`, one every `step` ticks, each `len` long. */
function alt(a: number, b: number, count: number, on = 0, step = 60, len = 50, ch = 0): F.N[] {
  return Array.from({ length: count }, (_, i) => ({ ch, p: i % 2 ? b : a, on: on + i * step, len, v: i ? 70 : 96 }));
}

function score(n: F.N[], twoVoices = false): ScoreModel {
  const raw = file(F.smf(n));
  const chans = channelsOf(raw).map((c) => ({ ...c, twoVoices: c.drum ? c.twoVoices : twoVoices }));
  return transcribe(raw, chans, defaultSettings()).score;
}

const events = (s: ScoreModel, part = 0) => s.parts[part].staves[0].measures.flatMap((m) => m.voices[0].events);
const notes = (s: ScoreModel, part = 0) => events(s, part).filter((e): e is Event & { kind: 'note' } => e.kind === 'note');

describe('trills (proposal §6.10)', () => {
  test('8 alternating 32nds C5/D5 become one C5 with a trill over the length', () => {
    const s = score([...alt(72, 74, 8), { ch: 0, p: 67, on: 480, len: 470 }]);
    const ns = notes(s);
    expect(ns[0].notes.map((n) => n.pitch)).toEqual([72]);
    expect(ns[0].marks).toContain('trill');
    expect(durTicks(ns[0])).toBe(480);
    expect(ns[0].notes[0].vel).toBe(96);
    expect(ns[1].notes[0].pitch).toBe(67);
    expect(ns).toHaveLength(2);
  });

  test('a half step (E/F) trills too', () => {
    const ns = notes(score(alt(76, 77, 8)));
    expect(ns).toHaveLength(1);
    expect(ns[0].notes[0].pitch).toBe(76);
    expect(ns[0].marks).toContain('trill');
  });

  test('a run of 6 (fewer than 4 alternations) stays notes', () => {
    const ns = notes(score(alt(72, 74, 6)));
    expect(ns).toHaveLength(6);
    expect(ns.some((e) => e.marks.includes('trill'))).toBe(false);
  });

  test('a minor third alternation stays notes', () => {
    expect(notes(score(alt(72, 75, 8)))).toHaveLength(8);
  });

  test('a slow (eighth note) alternation stays notes', () => {
    expect(notes(score(alt(72, 74, 8, 0, 240, 200)))).toHaveLength(8);
  });

  test('a run starting on the upper pitch trills on that pitch', () => {
    const ns = notes(score(alt(74, 72, 8)));
    expect(ns).toHaveLength(1);
    expect(ns[0].notes[0].pitch).toBe(74);
  });

  test('an accompaniment at other pitches does not stop the trill, and stays', () => {
    // Two voices: the held lower note goes to voice 2, the trill stays one note in voice 1.
    const s = score([...alt(72, 74, 8), { ch: 0, p: 67, on: 480, len: 470 }, { ch: 0, p: 60, on: 0, len: 1900 }], true);
    const trill = notes(s).find((e) => e.marks.includes('trill'));
    expect(trill?.notes.map((n) => n.pitch)).toEqual([72]);
    const lower = s.parts[0].staves[0].measures[0].voices[1].events;
    expect(lower.some((e) => e.kind === 'note' && e.notes[0].pitch === 60)).toBe(true);
  });

  test('drums never trill', () => {
    const ns = notes(score(alt(42, 44, 8, 0, 60, 30, 9)));
    expect(ns.length).toBeGreaterThan(1);
    expect(ns.some((e) => e.marks.includes('trill'))).toBe(false);
  });

  // A trill from beat 3 of bar 1 into bar 2: tied across the barline.
  const long = () => score([...alt(72, 74, 32, 960), { ch: 0, p: 67, on: 2880, len: 900 }]);

  test('bar durations sum to the meter; the tied trill is marked once', () => {
    const s = long();
    for (const [mi, m] of s.parts[0].staves[0].measures.entries())
      for (const v of m.voices) expect(v.events.reduce((t, e) => t + (e.kind === 'rest' && e.measureRest ? barTicks(s.measures[mi].meter) : durTicks(e)), 0)).toBe(barTicks(s.measures[mi].meter));
    const ns = notes(s);
    expect(ns.filter((e) => e.marks.includes('trill'))).toHaveLength(1);
    expect(ns.filter((e) => e.notes[0].pitch === 72).length).toBeGreaterThan(1);
  });

  test('MEI: a <trill> with a wavy line to the last tied note; Verovio draws it', async () => {
    const s = long();
    const mei = scoreToMei(s);
    const ns = notes(s).filter((e) => e.notes[0].pitch === 72);
    expect(mei).toContain(`<trill startid="#${ns[0].id}" endid="#${ns[ns.length - 1].id}" extender="true" place="above"/>`);
    expect(mei).not.toContain('artic="undefined"');
    const svg = (await engraver()).render(s, { pageSize: 'A4', view: 'page' }).pages[0];
    expect(svg).toContain('class="trill');
  });

  test('MusicXML export and import keep the trill', () => {
    const s = long();
    const xml = exportMusicXml(s);
    expect(xml).toContain('<trill-mark/>');
    expect(xml).toContain('<wavy-line type="start" number="1"/>');
    expect(xml).toContain('<wavy-line type="stop" number="1"/>');
    const back = importMusicXml(xml);
    expect(notes(back).filter((e) => e.marks.includes('trill'))).toHaveLength(1);
    expect(notes(back)[0].notes[0].pitch).toBe(72);
  });

  test('playback and "as notated" MIDI alternate main and upper note in 32nds over the length', () => {
    // E major key signature: the upper neighbour of C#5 is D#5.
    const raw = file(F.smf(alt(73, 75, 16), { key: [4, 0] }));
    const s = transcribe(raw, channelsOf(raw), defaultSettings()).score;
    const pn = perform(s).notes;
    expect(pn.map((n) => n.pitch)).toEqual(Array.from({ length: 16 }, (_, i) => (i % 2 ? 75 : 73)));
    expect(pn[0].start).toBe(0);
    expect(pn[1].start).toBe(60);
    expect(pn[15].end).toBeLessThanOrEqual(960);
    // C5 in C major goes to D5.
    const cMajor = perform(score(alt(72, 73, 8))).notes.map((n) => n.pitch);
    expect(new Set(cMajor)).toEqual(new Set([72, 74]));
    const midi = parseMidi(exportMidiNotated(s));
    const ons = midi.tracks.flat().filter((e) => e.type === 'noteOn' && 'velocity' in e && e.velocity > 0).map((e) => (e as { noteNumber: number }).noteNumber);
    expect(ons).toEqual(Array.from({ length: 16 }, (_, i) => (i % 2 ? 75 : 73)));
  });
});
