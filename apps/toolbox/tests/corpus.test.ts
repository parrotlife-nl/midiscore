/**
 * Round-trip corpus (proposal §16): every MIDI file in the repository, opened and exported with no operations,
 * keeps its events. The check uses `midi-file`'s parser on both the original and the exported bytes, so it doesn't
 * trust the Toolbox's own reader to judge its writer.
 */
import { describe, expect, test } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { parseMidi } from 'midi-file';
import { readMidi } from '../src/smf/read';
import { writeMidi } from '../src/smf/write';

const ROOT = decodeURIComponent(new URL('../../../tests/fixtures', import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1');

function midiFiles(dir: string, rel = ''): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? midiFiles(`${dir}/${e.name}`, `${rel}${e.name}/`) : e.name.endsWith('.mid') ? [`${rel}${e.name}`] : [],
  );
}

/** Each track as absolute-tick events, without the encoding details (deltas, running status) that may differ. */
function events(bytes: Uint8Array) {
  const m = parseMidi(bytes);
  return {
    header: m.header,
    tracks: m.tracks.map((track) => {
      let t = 0;
      return track.map((e) => {
        t += e.deltaTime;
        const { deltaTime: _d, running: _r, ...rest } = e as typeof e & { running?: boolean };
        return { t, ...rest };
      });
    }),
  };
}

const files = midiFiles(ROOT);

describe('round-trip corpus', () => {
  test('the corpus covers every fixture group', () => {
    expect(new Set(files.map((f) => f.split('/')[0]))).toEqual(new Set(['midas', 'score', 'toolbox']));
  });

  test.each(files)('%s keeps its events through open and export', (f) => {
    const original = new Uint8Array(readFileSync(`${ROOT}/${f}`));
    const { file, skipped } = readMidi(original);
    expect(skipped).toEqual([]);
    expect(events(writeMidi(file))).toEqual(events(original));
  });
});
