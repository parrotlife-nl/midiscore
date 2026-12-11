// @vitest-environment jsdom
import { describe, expect, test } from 'vitest';
import { parseMidi } from 'midi-file';
import * as F from '../../../tests/fixtures/build';
import { run, file, channelsOf } from '../../../tests/helpers';
import { exportMidiNotated, exportMidiPlayed } from '../src/export/midi';
import { exportMusicXml } from '../src/musicxml/export';
import { importMusicXml } from '../src/musicxml/import';
import { importMidiFile } from '@miditools/core';
import { transcribe } from '../src/transcribe/transcribe';
import { defaultSettings } from '../src/model/settings';
import { summarize } from '../src/transcribe/summary';
import type { ScoreModel } from '../src/model/score';

function combined() {
  const n: F.N[] = [];
  const add = (bytes: Uint8Array) => {
    const raw = importMidiFile(bytes);
    return raw;
  };
  void add;
  // bass + pad + drums + melody with triplets, in one file
  const pad = [[57, 60, 64], [53, 57, 60], [55, 59, 62], [57, 60, 64]];
  pad.forEach((c, i) => c.forEach((p) => n.push({ ch: 1, p, on: i * 1920, len: 1900, v: 70 })));
  for (let i = 0; i < 16; i++) n.push({ ch: 0, p: [45, 41, 43, 45][Math.floor(i / 4)], on: i * 480, len: i % 4 === 3 ? 200 : 470, v: i % 4 === 0 ? 120 : 80 });
  for (let i = 0; i < 32; i++) n.push({ ch: 9, p: 42, on: i * 240, len: 20, v: 80 });
  for (let i = 0; i < 4; i++) n.push({ ch: 9, p: 36, on: i * 1920, len: 20, v: 100 }, { ch: 9, p: 38, on: i * 1920 + 960, len: 20, v: 30 });
  for (let i = 0; i < 6; i++) n.push({ ch: 2, p: 72 + (i % 3), on: 1920 * 3 + i * 160, len: 150, v: 90 });
  n.push({ ch: 2, p: 76, on: 1920 * 3 + 960, len: 1400, v: 90 });
  return F.smf(n, { names: { 0: 'Bass', 1: 'Pad', 2: 'Lead', 9: 'Drums' }, bpm: 96 });
}

describe('MIDI export (§5.7)', () => {
  const raw = importMidiFile(combined());
  const { score } = transcribe(raw, channelsOf(raw), defaultSettings());
  test('as notated: type 1, named tracks, tempo, meter, key', () => {
    const m = parseMidi(exportMidiNotated(score));
    expect(m.header.format).toBe(1);
    expect(m.tracks.length).toBe(1 + score.parts.length);
    const names = m.tracks.map((t) => (t.find((e) => e.type === 'trackName') as { text: string } | undefined)?.text);
    expect(names.slice(1)).toEqual(score.parts.map((p) => p.name));
    expect(m.tracks[0].some((e) => e.type === 'setTempo' && Math.round(60000000 / e.microsecondsPerBeat) === 96)).toBe(true);
    expect(m.tracks[0].some((e) => e.type === 'timeSignature' && e.numerator === 4)).toBe(true);
    expect(m.tracks[0].some((e) => e.type === 'keySignature')).toBe(true);
  });
  test('as notated re-imports to the same notation', () => {
    const back = importMidiFile(exportMidiNotated(score));
    const again = transcribe(back, channelsOf(back), defaultSettings()).score;
    const strip = (s: string) => s.replace(/^.*\n/, '');
    expect(strip(summarize(again)).replace(/\(.*?\)/g, '')).toBe(strip(summarize(score)).replace(/\(.*?\)/g, ''));
  });
  test('as played keeps the raw timing', () => {
    const live = F.liveNoClock();
    const r = transcribe(live, channelsOf(live), { ...defaultSettings(), bpm: 100 });
    const m = parseMidi(exportMidiPlayed(live, r.score, channelsOf(live), 100));
    const ons = m.tracks[1].filter((e) => e.type === 'noteOn');
    let t = 0;
    const times: number[] = [];
    for (const e of m.tracks[1]) {
      t += e.deltaTime;
      if (e.type === 'noteOn') times.push(t);
    }
    expect(ons.length).toBe(8);
    expect(times.some((x) => x % 480 !== 0)).toBe(true);
  });
});

/** Two hands on one channel, engraved on a grand staff. */
function grandStaffScore(): ScoreModel {
  const n: F.N[] = [];
  for (let i = 0; i < 8; i++) n.push({ ch: 0, p: [72, 74, 76, 77, 79, 77, 76, 74][i], on: i * 240, len: 230, v: 60 + i * 6 });
  n.push({ ch: 0, p: 48, on: 0, len: 1900 }, { ch: 0, p: 55, on: 0, len: 1900 });
  n.push({ ch: 0, p: 64, on: 1920, len: 1900 }, { ch: 0, p: 67, on: 1920, len: 1900 }, { ch: 0, p: 43, on: 1920, len: 900 }, { ch: 0, p: 47, on: 2880, len: 900 });
  const raw = file(F.smf(n, { names: { 0: 'Piano' } }));
  const channels = channelsOf(raw).map((c) => ({ ...c, grandStaff: true }));
  return transcribe(raw, channels, defaultSettings()).score;
}

/** Everything the model supports, without ids. */
function norm(s: ScoreModel) {
  const slurMap = new Map<string, number>();
  let k = 0;
  return {
    meta: { title: s.meta.title, swing: s.meta.swing },
    measures: s.measures.map((m) => ({ meter: m.meter, key: m.key, tempo: m.tempo })),
    harmony: s.harmony.map((h) => ({ m: h.measure, at: h.at, sym: h.symbol })),
    parts: s.parts.map((p) => ({
      name: p.name,
      abbr: p.abbr,
      channel: p.channel,
      drum: p.drum,
      staves: p.staves.map((st) => ({
      clefs: st.clefs.map((c) => c.clef),
      measures: st.measures.map((m) => ({
        dynamics: m.dynamics,
        hairpins: m.hairpins,
        events: m.voices[0].events.map((e) => ({
          kind: e.kind,
          at: e.at,
          dur: { base: e.dur.base, dots: e.dur.dots, t: e.dur.tuplet ? [e.dur.tuplet.actual, e.dur.tuplet.normal] : null },
          marks: [...e.marks].sort(),
          beamed: !!e.beam,
          slurs: (e.slurs ?? []).map((x) => {
            const id = x.slice(2);
            if (!slurMap.has(id)) slurMap.set(id, k++);
            return x[0] + slurMap.get(id);
          }),
          notes: e.kind === 'note' ? e.notes.map((n) => ({ pitch: n.pitch, sp: n.spelling, vel: n.vel, tie: !!n.tieToNext, head: n.head === 'x' ? 'x' : 'n', ghost: !!n.ghost })) : null,
          mrest: e.kind === 'rest' ? !!e.measureRest : null,
        })),
      })),
      })),
    })),
  };
}

describe('MusicXML round trip (§7.1)', () => {
  const cases: [string, ScoreModel][] = [
    ['combined', run(file(combined())).score],
    ['drums', run(file(F.drumLoop())).score],
    ['bass', run(file(F.bassline())).score],
    ['pad', run(file(F.chordPad())).score],
    ['6/8', run(file(F.sixEight()), { meter: { count: 6, unit: 8 } }).score],
    ['swing', run(file(F.swingMelody())).score],
    ['grand staff', grandStaffScore()],
  ];
  test.each(cases)('%s: model → MusicXML → model is lossless', (_n, score) => {
    const xml = exportMusicXml(score);
    expect(xml).toContain('<score-partwise version="4.0">');
    const back = importMusicXml(xml);
    expect(norm(back)).toEqual(norm(score));
  });
  test('triplets and chord symbols are present in the combined case', () => {
    const xml = exportMusicXml(cases[0][1]);
    expect(xml).toContain('<time-modification><actual-notes>3</actual-notes>');
    expect(xml).toContain('<harmony');
    expect(xml).toContain('<sign>percussion</sign>');
  });
  test('modes are written as the vocabulary\'s MusicXML mode and read back by it', () => {
    const score = run(file(F.bassline())).score;
    score.measures[0].key = { fifths: 0, mode: 'harmonic_minor' };
    expect(exportMusicXml(score)).toContain('<mode>minor</mode>');
    score.measures[0].key = { fifths: 0, mode: 'dorian' };
    const xml = exportMusicXml(score);
    expect(xml).toContain('<mode>dorian</mode>');
    expect(importMusicXml(xml).measures[0].key).toEqual({ fifths: 0, mode: 'dorian' });
  });
});
