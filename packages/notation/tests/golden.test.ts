import { describe, expect, test, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import * as F from '../../../tests/fixtures/build';

/**
 * Two voices per staff is opt-in: with `twoVoices` off, MEI, MusicXML and MIDI must stay byte for byte what one-voice
 * Score wrote. The golden files were written by the one-voice code from these same inputs.
 */
const DIR = decodeURIComponent(new URL('./golden', import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1');

function pianoNotes(): F.N[] {
  const n: F.N[] = [];
  const mel = [64, 65, 67, 69, 71, 69, 67, 65];
  for (let b = 0; b < 2; b++) mel.forEach((p, i) => n.push({ ch: 0, p, on: b * 1920 + i * 240, len: 230 }));
  n.push({ ch: 0, p: 48, on: 0, len: 950 }, { ch: 0, p: 43, on: 960, len: 950 }, { ch: 0, p: 41, on: 1920, len: 1900 });
  [[48, 64], [50, 65], [52, 67], [53, 69]].forEach((c, i) => c.forEach((p) => n.push({ ch: 0, p, on: 3840 + i * 480, len: 470 })));
  n.push({ ch: 0, p: 72, on: 5760, len: 950 });
  return n;
}
const piano = () => F.smf(pianoNotes(), { names: { 0: 'Piano' }, key: [0, 0] });
const cases: [string, () => Uint8Array, boolean][] = [
  ['piano', piano, false],
  ['grand-staff', piano, true],
  ['drum-loop', F.drumLoop, false],
  ['triplets', F.triplets, false],
  ['swing', F.swingMelody, false],
];

describe('twoVoices off writes the same files as one-voice Score', () => {
  for (const [name, bytes, grandStaff] of cases)
    test(name, async () => {
      // Ids come from the clock and a module counter: fix the clock and start every case with fresh modules.
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
      vi.resetModules();
      try {
        const N = await import('@miditools/notation');
        const H = await import('../../../tests/helpers');
        const raw = H.file(bytes());
        const channels = H.channelsOf(raw).map((c) => ({ ...c, grandStaff }));
        expect(channels.every((c) => !c.twoVoices)).toBe(true);
        const { score } = N.transcribe(raw, channels, N.defaultSettings());
        expect(N.scoreToMei(score)).toBe(readFileSync(`${DIR}/${name}.mei`, 'utf8'));
        expect(N.exportMusicXml(score)).toBe(readFileSync(`${DIR}/${name}.musicxml`, 'utf8'));
        expect(Array.from(N.exportMidiNotated(score))).toEqual(Array.from(readFileSync(`${DIR}/${name}.mid`)));
      } finally {
        vi.useRealTimers();
      }
    });
});
