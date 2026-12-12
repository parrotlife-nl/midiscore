// @vitest-environment jsdom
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
    const back = await readMusicXml(enc(exportMusicXml(s)));
    expect(back.measures.length).toBe(s.measures.length);
    expect(back.parts.map((p) => p.name)).toEqual(s.parts.map((p) => p.name));
  });

  test('a compressed .mxl opens through its container, or without one', async () => {
    const xml = exportMusicXml(score());
    for (const container of [true, false]) {
      const b = await mxl(xml, container);
      expect(isMusicXml('song.mxl', b)).toBe(true);
      expect((await readMusicXml(b)).measures.length).toBe(score().measures.length);
    }
  });

  test('damaged and unsupported files are refused with a plain message', async () => {
    await expect(readMusicXml(enc('<score-partwise><part'))).rejects.toThrow(/not well-formed/);
    await expect(readMusicXml(enc('<?xml version="1.0"?><score-timewise/>'))).rejects.toThrow(/timewise/);
    await expect(readMusicXml(enc('<?xml version="1.0"?><svg/>'))).rejects.toThrow(/not a MusicXML score/);
    await expect(readMusicXml(new Uint8Array([0x50, 0x4b, 3, 4, 0, 0]))).rejects.toThrow(/damaged/);
  });
});
