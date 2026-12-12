// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import JSZip from 'jszip';
import { exportMusicXml } from '@miditools/notation';
import * as F from '../../../tests/fixtures/build';
import { file, run } from '../../../tests/helpers';
import { isMusicXml, readMusicXml } from '../src/musicxml';

const enc = (s: string) => new TextEncoder().encode(s);
const score = () => run(file(F.bassline())).score;

async function mxl(xml: string, container = true): Promise<Uint8Array> {
  const zip = new JSZip();
  if (container) zip.file('META-INF/container.xml', '<?xml version="1.0"?><container><rootfiles><rootfile full-path="score/song.musicxml"/></rootfiles></container>');
  zip.file(container ? 'score/song.musicxml' : 'song.musicxml', xml);
  return zip.generateAsync({ type: 'uint8array' });
}

describe('opening MusicXML (§5.8)', () => {
  test('a .musicxml file becomes the score it was exported from', async () => {
    const s = score();
    const { score: back, report } = await readMusicXml(enc(exportMusicXml(s)));
    expect(report).toEqual([]);
    expect(back.measures.length).toBe(s.measures.length);
    expect(back.parts.map((p) => p.name)).toEqual(s.parts.map((p) => p.name));
  });

  test('a compressed .mxl opens through its container, or without one', async () => {
    const xml = exportMusicXml(score());
    for (const container of [true, false]) {
      const b = await mxl(xml, container);
      expect(isMusicXml('song.mxl', b)).toBe(true);
      expect((await readMusicXml(b)).score.measures.length).toBe(score().measures.length);
    }
  });

  test('damaged and unsupported files are refused with a plain message', async () => {
    await expect(readMusicXml(enc('<score-partwise><part'))).rejects.toThrow(/not well-formed/);
    await expect(readMusicXml(enc('<?xml version="1.0"?><score-timewise/>'))).rejects.toThrow(/timewise/);
    await expect(readMusicXml(enc('<?xml version="1.0"?><svg/>'))).rejects.toThrow(/not a MusicXML score/);
    await expect(readMusicXml(new Uint8Array([0x50, 0x4b, 3, 4, 0, 0]))).rejects.toThrow(/damaged/);
  });

  // Written by hand, not by our exporter, so the reader is checked against MusicXML as the standard defines it.
  // divisions 4 (a quarter is 4). Bar 1: G major, 4/4, treble over bass; bar 2: B♭ major, 3/4.
  const HAND = readFileSync('apps/score/tests/fixtures/hand-grand-staff.musicxml', 'utf8');

  test('a hand-written grand staff: pitches, durations, tie, second staff, key and time change', async () => {
    const { score: s, report } = await readMusicXml(enc(HAND));
    expect(report).toEqual([]);
    expect(s.meta.title).toBe('Hand');
    expect(s.measures.map((m) => [m.meter.count, m.meter.unit, m.key?.fifths])).toEqual([[4, 4, 1], [3, 4, -2]]);
    expect(s.parts).toHaveLength(1);
    const [p] = s.parts;
    expect([p.name, p.abbr, p.staves.length]).toEqual(['Piano', 'Pno.', 2]);
    expect(p.staves.map((st) => st.clefs[0].clef)).toEqual(['treble', 'bass']);
    // Each event as pitch(es) or "r", base value and dots, start in quarters; a tied note ends in "~".
    const bar = (si: number, mi: number) =>
      p.staves[si].measures[mi].voices[0].events.map((e) => {
        const what = e.kind === 'rest' ? 'r' : e.notes.map((n) => `${n.pitch}${n.spelling.step}${n.spelling.alter || ''}${n.tieToNext ? '~' : ''}`).join('+');
        return `${what}/${e.dur.base}${'.'.repeat(e.dur.dots)}@${(e.at.n / e.at.d) * 4}`;
      });
    expect(bar(0, 0)).toEqual(['76E/4@0', '78F1~/2.@1']);
    expect(bar(0, 1)).toEqual(['78F1/4@0', 'r/2@1']);
    expect(bar(1, 0)).toEqual(['43G/1@0']);
    expect(bar(1, 1)).toEqual(['46B-1/4@0', '50D/2@1']);
  });

  test('what the score cannot hold is reported: a lyric kept, a print layout left out', async () => {
    const xml = readFileSync('apps/score/tests/fixtures/hand-grand-staff.musicxml', 'utf8')
      .replace('<measure number="2">', '<measure number="2">\n      <print new-system="yes"/>')
      .replace('<type>quarter</type><staff>1</staff></note>', '<type>quarter</type><staff>1</staff><lyric><text>la</text></lyric></note>');
    const { score, report } = await readMusicXml(enc(xml));
    expect(score.measures).toHaveLength(2);
    expect(report).toEqual(['Kept but not editable: 1 lyric line.', 'Not imported: 1 layout instruction.']);
  });
});
