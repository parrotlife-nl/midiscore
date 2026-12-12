// @vitest-environment jsdom
import { describe, expect, test } from 'vitest';
import { parseMidi } from 'midi-file';
import * as F from '../../../tests/fixtures/build';
import { channelsOf, engraver, file, run } from '../../../tests/helpers';
import { exportMidiNotated } from '../src/export/midi';
import { exportMusicXml } from '../src/musicxml/export';
import { importMusicXml } from '../src/musicxml/import';
import { measureTicks, scoreToMei } from '../src/engrave/mei';
import { barTicks } from '@miditools/core';
import { summarize } from '../src/transcribe/summary';
import { perform } from '../src/playback/perform';
import { defaultSettings } from '../src/model/settings';
import { transcribe } from '../src/transcribe/transcribe';
import type { Event, ScoreModel } from '../src/model/score';

const melody = (notes: F.N[]) => run(file(F.smf(notes))).score;
const events = (s: ScoreModel, bar: number, part = 0) => s.parts[part].staves[0].measures[bar].voices[0].events;
const graceEvs = (s: ScoreModel) => s.parts.flatMap((p) => p.staves.flatMap((st) => st.measures.flatMap((m) => m.voices[0].events.filter((e) => e.grace))));
const pitches = (e: Event) => (e.kind === 'note' ? e.notes.map((n) => n.pitch) : []);

function barsSumToMeter(s: ScoreModel) {
  for (const p of s.parts)
    for (const st of p.staves)
      st.measures.forEach((m, i) => {
        const evs = m.voices[0].events;
        if (evs.length === 1 && evs[0].kind === 'rest' && evs[0].measureRest) return;
        expect(measureTicks(evs)).toBe(barTicks(s.measures[i].meter));
      });
}

// A quarter-note line C D E F with a grace before E (at beat 3).
const single: F.N[] = [
  { ch: 0, p: 60, on: 0, len: 470 },
  { ch: 0, p: 62, on: 480, len: 470 },
  { ch: 0, p: 63, on: 925, len: 30 }, // grace (E♭), 35 ticks before beat 3, ends 5 ticks before it
  { ch: 0, p: 64, on: 960, len: 470 },
  { ch: 0, p: 65, on: 1440, len: 470 },
];

describe('grace notes (§6.10)', () => {
  test('a single grace before a quarter takes no time and keeps its pitch', () => {
    const s = melody(single);
    const evs = events(s, 0);
    const gi = evs.findIndex((e) => e.grace);
    expect(gi).toBeGreaterThan(0);
    expect(pitches(evs[gi])).toEqual([63]);
    expect(evs[gi].dur).toEqual({ base: 8, dots: 0 });
    // attached before the main note, at its position
    expect(pitches(evs[gi + 1])).toEqual([64]);
    expect(evs[gi].at).toEqual(evs[gi + 1].at);
    // the quarter before is not shortened by it
    expect(summarize(s)).toContain('C4:4 D4:4 grace');
    expect(summarize(s)).toContain('E4:4 F4:4');
    barsSumToMeter(s);
  });

  test('accidental of the grace note is laid out in the bar; the main note after it shows its natural', () => {
    const s = melody(single);
    scoreToMei(s); // lays out accidentals
    const evs = events(s, 0);
    const g = evs.find((e) => e.grace)!;
    expect(g.kind === 'note' && g.notes[0].accid).toBeTruthy();
    const main = evs[evs.indexOf(g) + 1];
    if (g.kind === 'note' && main.kind === 'note' && g.notes[0].spelling.step === main.notes[0].spelling.step) expect(main.notes[0].accid).toBe('n');
  });

  test('a two-note grace group before one main note', () => {
    const s = melody([
      { ch: 0, p: 60, on: 0, len: 470 },
      { ch: 0, p: 67, on: 400, len: 30 },
      { ch: 0, p: 65, on: 440, len: 30 },
      { ch: 0, p: 64, on: 480, len: 940 },
      { ch: 0, p: 60, on: 1440, len: 470 },
    ]);
    const evs = events(s, 0);
    const gs = evs.filter((e) => e.grace);
    expect(gs.map(pitches)).toEqual([[67], [65]]);
    expect(gs.every((e) => e.dur.base === 16)).toBe(true);
    const i = evs.indexOf(gs[1]);
    expect(pitches(evs[i + 1])).toEqual([64]);
    barsSumToMeter(s);
  });

  test('a fast on-grid 32nd run stays normal notes', () => {
    const n: F.N[] = [];
    for (let i = 0; i < 8; i++) n.push({ ch: 0, p: 60 + i, on: i * 60, len: 50 });
    n.push({ ch: 0, p: 72, on: 480, len: 1400 });
    const s = melody(n);
    expect(graceEvs(s)).toHaveLength(0);
    const played = events(s, 0).flatMap(pitches);
    for (let i = 0; i < 8; i++) expect(played).toContain(60 + i);
    barsSumToMeter(s);
  });

  test('a short note far from the next one stays a normal note', () => {
    const s = melody([
      { ch: 0, p: 60, on: 0, len: 470 },
      { ch: 0, p: 62, on: 700, len: 30 }, // off the grid but ends 230 ticks before the next note
      { ch: 0, p: 64, on: 960, len: 470 },
    ]);
    expect(graceEvs(s)).toHaveLength(0);
  });

  test('a short off-grid note with no following note stays a normal note (kept by the length rule)', () => {
    const s = melody([
      { ch: 0, p: 60, on: 0, len: 470 },
      { ch: 0, p: 64, on: 515, len: 30 },
    ]);
    expect(graceEvs(s)).toHaveLength(0);
    expect(events(s, 0).some((e) => pitches(e).includes(64))).toBe(true);
  });

  test('drum notes never become grace notes (a flam stays as played)', () => {
    const s = run(file(F.smf([
      { ch: 9, p: 38, on: 925, len: 20 },
      { ch: 9, p: 38, on: 960, len: 20 },
      { ch: 9, p: 36, on: 0, len: 20 },
      { ch: 9, p: 36, on: 1440, len: 20 },
    ]))).score;
    expect(graceEvs(s)).toHaveLength(0);
  });

  test('a grace note before a bar line attaches to the first note of the next bar', () => {
    const s = melody([
      { ch: 0, p: 60, on: 0, len: 1880 },
      { ch: 0, p: 66, on: 1885, len: 30 },
      { ch: 0, p: 67, on: 1920, len: 1900 },
    ]);
    expect(events(s, 0).some((e) => e.grace)).toBe(false);
    const evs = events(s, 1);
    expect(evs[0].grace).toBe(true);
    expect(pitches(evs[0])).toEqual([66]);
    expect(pitches(evs[1])).toEqual([67]);
    expect(evs[0].at).toEqual({ n: 0, d: 1 });
    barsSumToMeter(s);
  });

  test('MEI writes the grace note before the main note; Verovio renders it', async () => {
    const s = melody(single);
    const mei = scoreToMei(s);
    const g = mei.indexOf('grace="unacc"');
    expect(g).toBeGreaterThan(0);
    // E♭ leading up to E is spelled D♯
    expect(mei.slice(g - 100, g + 100)).toMatch(/pname="d" oct="4" dur="8" grace="unacc" stem.mod="1slash"><accid accid="s"\/>/);
    expect(mei.indexOf('pname="e" oct="4" dur="4"')).toBeGreaterThan(g);
    const svg = (await engraver()).render(s, { pageSize: 'A4', view: 'page' }).pages[0];
    expect(svg).toContain(`data-id="${graceEvs(s)[0].id}"`);
  });

  test('MusicXML writes <grace> without a duration, and import → export round-trips it', () => {
    const s = melody(single);
    const xml = exportMusicXml(s);
    const note = xml.split('<note').find((x) => x.includes('<grace'))!;
    expect(note).toContain('<grace slash="yes"/>');
    expect(note).not.toContain('<duration>');
    const back = importMusicXml(xml);
    const evs = events(back, 0);
    const gi = evs.findIndex((e) => e.grace);
    expect(pitches(evs[gi])).toEqual([63]);
    expect(pitches(evs[gi + 1])).toEqual([64]);
    expect(summarize(back)).toBe(summarize(s));
    expect(exportMusicXml(back)).toBe(xml);
  });

  test('MIDI "as notated": the grace pitch sounds once, a 32nd before the main note', () => {
    const s = melody(single);
    const perf = perform(s);
    const g = perf.notes.filter((n) => n.pitch === 63);
    expect(g).toHaveLength(1);
    expect(g[0].start).toBe(900);
    expect(g[0].end).toBe(960);
    // the note before makes room for it
    expect(perf.notes.find((n) => n.pitch === 62)!.end).toBeLessThanOrEqual(900);
    const midi = parseMidi(exportMidiNotated(s));
    const ons: { t: number; p: number }[] = [];
    for (const tr of midi.tracks) {
      let t = 0;
      for (const ev of tr) {
        t += ev.deltaTime;
        if (ev.type === 'noteOn' && ev.velocity > 0) ons.push({ t, p: ev.noteNumber });
      }
    }
    const grace = ons.filter((x) => x.p === 63);
    expect(grace).toHaveLength(1);
    expect(grace[0].t).toBeLessThan(ons.find((x) => x.p === 64)!.t);
  });

  test('with two voices, a grace before an upper-voice note lands in voices[0] before it and survives MusicXML', () => {
    // An eighth-note melody over a held half-note bass; the grace (F♯4) leads into the G4 on beat 2.
    const n: F.N[] = [64, 65, 67, 69, 71, 69, 67, 65].map((p, i) => ({ ch: 0, p, on: i * 240, len: 230 }));
    n.push({ ch: 0, p: 48, on: 0, len: 950 }, { ch: 0, p: 43, on: 960, len: 950 }, { ch: 0, p: 66, on: 445, len: 30 });
    const raw = file(F.smf(n, { names: { 0: 'Piano' }, key: [0, 0] }));
    const channels = channelsOf(raw).map((c) => ({ ...c, twoVoices: true }));
    const { score } = transcribe(raw, channels, defaultSettings());
    const check = (s: ScoreModel) => {
      const voices = s.parts[0].staves[0].measures[0].voices;
      expect(voices).toHaveLength(2);
      const up = voices[0].events;
      const gi = up.findIndex((e) => e.grace);
      expect(pitches(up[gi])).toEqual([66]);
      expect(pitches(up[gi + 1])).toEqual([67]);
      expect(voices[1].events.some((e) => e.grace)).toBe(false);
    };
    check(score);
    const xml = exportMusicXml(score);
    expect(xml).toContain('<grace slash="yes"/>');
    check(importMusicXml(xml));
  });
});
