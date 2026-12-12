// @vitest-environment jsdom
import { describe, expect, test } from 'vitest';
import { parseMidi } from 'midi-file';
import * as F from '../../../tests/fixtures/build';
import { channelsOf, engraver, file } from '../../../tests/helpers';
import { scoreToMei } from '../src/engrave/mei';
import { exportMidiNotated } from '../src/export/midi';
import { exportMusicXml } from '../src/musicxml/export';
import { importMusicXml, importMusicXmlReport } from '../src/musicxml/import';
import { defaultSettings } from '../src/model/settings';
import type { ScoreModel } from '../src/model/score';
import { durTicks } from '../src/transcribe/beams';
import { summarize } from '../src/transcribe/summary';
import { transcribe } from '../src/transcribe/transcribe';
import { assignVoices } from '../src/transcribe/voices';

/**
 * One channel, two hands: bars 1–2 a moving eighth-note melody over a held bass in half and whole notes, bar 3 both
 * hands in quarters that start and end together, bar 4 the melody alone.
 */
function notes(): F.N[] {
  const n: F.N[] = [];
  const mel = [64, 65, 67, 69, 71, 69, 67, 65];
  for (let b = 0; b < 2; b++) mel.forEach((p, i) => n.push({ ch: 0, p, on: b * 1920 + i * 240, len: 230 }));
  n.push({ ch: 0, p: 48, on: 0, len: 950 }, { ch: 0, p: 43, on: 960, len: 950 }, { ch: 0, p: 41, on: 1920, len: 1900 });
  [[48, 64], [50, 65], [52, 67], [53, 69]].forEach((c, i) => c.forEach((p) => n.push({ ch: 0, p, on: 3840 + i * 480, len: 470 })));
  n.push({ ch: 0, p: 72, on: 5760, len: 950 });
  return n;
}

function piano(twoVoices: boolean, extra: F.N[] = []) {
  const raw = file(F.smf([...notes(), ...extra], { names: { 0: 'Piano', 9: 'Drums' }, key: [0, 0] }));
  const channels = channelsOf(raw).map((c) => ({ ...c, twoVoices }));
  return transcribe(raw, channels, defaultSettings());
}

const barLines = (score: ScoreModel, part = 0) => summarize(score).split('\n').filter((l) => /^\s+\d+\|/.test(l)).slice(part * 4, part * 4 + 4).map((l) => l.replace(/^\s+\d+\|\s*/, ''));

describe('two voices per staff (Score proposal §9)', () => {
  test('the melody goes to voice 1, the held bass to voice 2', () => {
    const { score } = piano(true);
    expect(barLines(score)).toEqual([
      'E4:8 F4:8 G4:8 A4:8 B4:8 A4:8 G4:8 F4:8 || C3:2 G2:2',
      'E4:8 F4:8 G4:8 A4:8 B4:8 A4:8 G4:8 F4:8 || F2:1',
      // Notes that start and end together stay one chord in one voice; voice 2 is left out.
      '[C3 E4]:4 [D3 F4]:4 [E3 G4]:4 [F3 A4]:4',
      'C5:2 r2',
    ]);
  });

  test("each voice's durations fill the bar", () => {
    const { score } = piano(true);
    for (const m of score.parts[0].staves[0].measures)
      for (const v of m.voices) expect(v.events.reduce((s, e) => s + (e.kind === 'rest' && e.measureRest ? 1920 : durTicks(e)), 0)).toBe(1920);
  });

  test('off, the same input gives one voice as before', () => {
    const { score } = piano(false);
    expect(score.parts[0].staves[0].measures.every((m) => m.voices.length === 1)).toBe(true);
    const lines = barLines(score);
    expect(lines[0]).not.toContain('||');
    expect(lines[2]).toBe('[C3 E4]:4 [D3 F4]:4 [E3 G4]:4 [F3 A4]:4');
  });

  test('drums ignore the setting', () => {
    const drums: F.N[] = [];
    for (let i = 0; i < 16; i++) drums.push({ ch: 9, p: 42, on: i * 240, len: 20 });
    drums.push({ ch: 9, p: 36, on: 0, len: 900 }, { ch: 9, p: 36, on: 1920, len: 900 });
    const on = piano(true, drums).score;
    const off = piano(false, drums).score;
    const drumPart = (s: ScoreModel) => s.parts.find((p) => p.drum)!;
    expect(drumPart(on).staves[0].measures.every((m) => m.voices.length === 1)).toBe(true);
    expect(summarize({ ...on, parts: [drumPart(on)] })).toBe(summarize({ ...off, parts: [drumPart(off)] }));
  });

  test('a grand staff splits into voices within each staff', () => {
    const raw = file(F.smf(notes(), { names: { 0: 'Piano' } }));
    const channels = channelsOf(raw).map((c) => ({ ...c, twoVoices: true, grandStaff: true }));
    const { score } = transcribe(raw, channels, defaultSettings());
    // The hands are on separate staves, so each staff holds one line and needs no second voice.
    expect(score.parts[0].staves.every((st) => st.measures.every((m) => m.voices.length === 1))).toBe(true);
  });

  test('MEI writes one layer per voice', () => {
    const { score } = piano(true);
    const mei = scoreToMei(score);
    const m1 = mei.slice(mei.indexOf('<measure n="1"'), mei.indexOf('<measure n="2"'));
    expect(m1).toContain('<layer n="1">');
    expect(m1).toContain('<layer n="2">');
    const m3 = mei.slice(mei.indexOf('<measure n="3"'), mei.indexOf('<measure n="4"'));
    expect(m3).not.toContain('<layer n="2">');
  });

  test('Verovio engraves both voices, stems of voice 1 up and voice 2 down', async () => {
    const e = await engraver();
    const { score } = piano(true);
    const svg = e.render(score, { pageSize: 'A4', view: 'page' }).pages[0];
    const [upper, lower] = score.parts[0].staves[0].measures[0].voices;
    // A stem path runs from the notehead to its end: y falls for a stem up and rises for a stem down.
    const stemRise = (id: string) => {
      const m = /class="stem"[^>]*>\s*<path d="M\d+ (\d+) L\d+ (\d+)"/.exec(svg.slice(svg.indexOf(`data-id="${id}"`)))!;
      return Number(m[1]) - Number(m[2]);
    };
    expect(stemRise(upper.events[0].id)).toBeGreaterThan(0);
    expect(stemRise(lower.events[0].id)).toBeLessThan(0);
  });

  test('MusicXML export and import keep the voices', () => {
    const { score } = piano(true);
    const xml = exportMusicXml(score);
    expect(xml).toContain('<voice>2</voice>');
    expect(xml).toContain('<stem>down</stem>');
    const back = importMusicXml(xml);
    expect(barLines(back)).toEqual(barLines(score));
    expect(back.parts[0].staves[0].measures.map((m) => m.voices.length)).toEqual([2, 2, 1, 1]);
  });

  test('MIDI export plays every note once', () => {
    const { score } = piano(true);
    const m = parseMidi(exportMidiNotated(score));
    const ons = m.tracks.slice(1).flatMap((t) => {
      let tick = 0;
      return t.flatMap((e) => {
        tick += e.deltaTime;
        return e.type === 'noteOn' && e.velocity > 0 ? [[tick, e.noteNumber]] : [];
      });
    });
    const byTime = (a: number[], b: number[]) => a[0] - b[0] || a[1] - b[1];
    // The input is played on the grid, so every note sounds at its own onset in the notated export.
    expect(ons.sort(byTime)).toEqual(notes().map((n) => [n.on, n.p]).sort(byTime));
  });

  test('assignVoices: a chord whose notes end apart splits, the higher note up', () => {
    const chord = (lowOff: number) => [{ at: 0, notes: [{ pitch: 72, on: 0, off: 470 }, { pitch: 60, on: 0, off: lowOff }] }];
    // C5 a quarter over C4 a whole: two lines.
    expect(assignVoices(chord(1900), () => 0)).toEqual([[0, 1]]);
    // Both a quarter: one chord in one voice.
    expect(assignVoices(chord(470), () => 0)).toEqual([[0, 0]]);
  });

  test('assignVoices: one line stays in the upper voice', () => {
    const line = [60, 62, 64, 65].map((p, i) => ({ at: i * 480, notes: [{ pitch: p, on: i * 480, off: i * 480 + 470 }] }));
    expect(assignVoices(line, () => 0)).toEqual([[0], [0], [0], [0]]);
  });
});

describe('MusicXML import checks every voice of a bar against the meter', () => {
  const xml = (lower: string) => `<?xml version="1.0"?>
<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
<part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>${'<note><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note>'.repeat(4)}<backup><duration>4</duration></backup>${lower}</measure></part></score-partwise>`;
  const low = (dur: number, type: string) => `<note><pitch><step>C</step><octave>3</octave></pitch><duration>${dur}</duration><voice>2</voice><type>${type}</type></note>`;

  test('two voices that each fill the bar give no problem', () => {
    const r = importMusicXmlReport(xml(low(4, 'whole')));
    expect(r.report).toEqual([]);
    expect(r.score.parts[0].staves[0].measures[0].voices.map((v) => v.events.length)).toEqual([4, 1]);
  });

  test('a lower voice longer than the meter makes the bar overfull', () => {
    expect(importMusicXmlReport(xml(low(4, 'whole') + low(1, 'quarter'))).report).toEqual(['Bar 1 of Piano is overfull: 5 beats in a 4/4 bar.']);
  });
});
