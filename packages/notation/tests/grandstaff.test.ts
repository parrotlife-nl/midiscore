import { describe, expect, test } from 'vitest';
import * as F from '../../../tests/fixtures/build';
import { channelsOf, engraver, file } from '../../../tests/helpers';
import { scoreToMei } from '../src/engrave/mei';
import { exportMusicXml } from '../src/musicxml/export';
import { defaultSettings } from '../src/model/settings';
import { summarize } from '../src/transcribe/summary';
import { transcribe } from '../src/transcribe/transcribe';

/** Piano on channel 1 (right hand eighths, left hand held fifths, a chord across middle C), bass on channel 2. */
function piano(grand = true) {
  const n: F.N[] = [];
  for (let i = 0; i < 8; i++) n.push({ ch: 0, p: [72, 74, 76, 77, 79, 77, 76, 74][i], on: i * 240, len: 230 });
  n.push({ ch: 0, p: 48, on: 0, len: 1900 }, { ch: 0, p: 55, on: 0, len: 1900 });
  // Bar 2: a hand-sized chord across middle C (mean below C4: lower staff), then a wide two-hand interval.
  n.push({ ch: 0, p: 55, on: 1920, len: 900 }, { ch: 0, p: 60, on: 1920, len: 900 }, { ch: 0, p: 64, on: 1920, len: 900 });
  n.push({ ch: 0, p: 40, on: 2880, len: 900 }, { ch: 0, p: 72, on: 2880, len: 900 });
  n.push({ ch: 1, p: 36, on: 0, len: 1900 }, { ch: 1, p: 36, on: 1920, len: 1900 });
  const raw = file(F.smf(n, { names: { 0: 'Piano', 1: 'Bass' } }));
  const channels = channelsOf(raw).map((c) => ({ ...c, grandStaff: grand && c.channel === 0 }));
  return transcribe(raw, channels, defaultSettings());
}

const bars = (text: string, header: string) => {
  const lines = text.split('\n');
  const i = lines.indexOf(header);
  const out: string[] = [];
  for (let j = i + 1; j < lines.length && /^\s+\d+\|/.test(lines[j]); j++) out.push(lines[j].replace(/^\s+\d+\|\s*/, ''));
  return out;
};

describe('grand staff (Score proposal §6.9)', () => {
  test('splits a piano part at middle C onto treble and bass staves', () => {
    const { score } = piano();
    const p = score.parts[0];
    expect(p.staves.map((s) => s.clefs[0].clef)).toEqual(['treble', 'bass']);
    expect(p.staves.map((s) => s.id)).toEqual(['p1s1', 'p1s2']);
    const text = summarize(score);
    expect(bars(text, 'Piano staff 1 (treble)')).toEqual(['C5:8 D5:8 E5:8 F5:8 G5:8 F5:8 E5:8 D5:8', 'r2 C5:2']);
    // The left hand's whole notes are not cut by the right hand's eighths.
    expect(bars(text, 'Piano staff 2 (bass)')).toEqual(['[C3 G3]:1', '[G3 C4 E4]:2 E2:2']);
  });

  test('every bar of both staves fills the bar', () => {
    const { score } = piano();
    for (const st of score.parts[0].staves) {
      for (const m of st.measures) {
        const ticks = m.voices[0].events.reduce((s, e) => s + (e.kind === 'rest' && e.measureRest ? 1920 : (1920 / e.dur.base) * (2 - 1 / 2 ** e.dur.dots)), 0);
        expect(ticks).toBe(1920);
      }
    }
  });

  test('other parts and single-staff transcription stay as they were', () => {
    const one = piano(false).score;
    expect(one.parts[0].staves).toHaveLength(1);
    expect(one.parts[1].staves).toHaveLength(1);
    expect(piano().score.parts[1]).toMatchObject({ name: 'Bass', staves: [{ id: 'p2s1' }] });
    const mei = scoreToMei(one);
    expect(mei).not.toContain('symbol="brace"');
    expect(mei).toContain('<staffDef n="1" lines="5" clef.shape="G" clef.line="2"><label>Piano</label>');
  });

  test('a channel on a grand staff is not proposed for one again', () => {
    expect(piano().info.grandStaff).toEqual([]);
  });

  test('MEI: a braced group with two staves, numbered on through the next part', () => {
    const mei = scoreToMei(piano().score);
    expect(mei).toContain(
      '<staffGrp symbol="brace" bar.thru="true"><label>Piano</label><labelAbbr>Pia.</labelAbbr><staffDef n="1" lines="5" clef.shape="G" clef.line="2"></staffDef><staffDef n="2" lines="5" clef.shape="F" clef.line="4"></staffDef></staffGrp>',
    );
    expect(mei).toMatch(/<staffDef n="3" lines="5" clef.shape="F" clef.line="4"[^>]*><label>Bass<\/label>/);
    const m1 = mei.slice(mei.indexOf('<measure n="1"'), mei.indexOf('</measure>'));
    expect(m1.match(/<staff n="\d">/g)).toEqual(['<staff n="1">', '<staff n="2">', '<staff n="3">']);
  });

  test('MusicXML: two staves in one part, the second after a backup', () => {
    const xml = exportMusicXml(piano().score);
    const part = xml.slice(xml.indexOf('<part id="p1">'), xml.indexOf('</part>'));
    expect(part).toContain('<staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef>');
    const m1 = part.slice(0, part.indexOf('</measure>'));
    expect(m1).toContain('<backup><duration>1920</duration></backup>');
    expect(m1.indexOf('<staff>2</staff>')).toBeGreaterThan(m1.indexOf('<backup>'));
    expect(m1).toContain('<voice>5</voice>');
    const bass = xml.slice(xml.indexOf('<part id="p2">'));
    expect(bass).not.toContain('<staves>');
    expect(bass).not.toContain('<staff>');
  });

  test('Verovio engraves both staves; ids of both are in the SVG', async () => {
    const e = await engraver();
    const { score } = piano();
    const svg = e.render(score, { pageSize: 'A4', view: 'page' }).pages[0];
    for (const st of score.parts[0].staves) expect(svg).toContain(`data-id="${st.measures[0].voices[0].events[0].id}"`);
  });
});
