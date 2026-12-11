import { describe, expect, test } from 'vitest';
import { chooseClef } from '../src/transcribe/clef';
import { layoutAccidentals } from '../src/transcribe/accidentals';
import * as F from '../../../tests/fixtures/build';
import { run, file } from '../../../tests/helpers';

describe('accidentals (§6.8)', () => {
  test('accidentals hold until the bar line', () => {
    const n: F.N[] = [61, 61, 62, 60].map((p, i) => ({ ch: 0, p, on: i * 480, len: 470 }));
    const { score } = run(file(F.smf(n)), { key: { fifths: 0, mode: 'major' } });
    layoutAccidentals(score);
    const evs = score.parts[0].staves[0].measures[0].voices[0].events;
    const acc = evs.map((e) => (e.kind === 'note' ? e.notes[0].accid ?? '-' : 'r'));
    expect(acc).toEqual(['s', '-', '-', 'n']);
  });
});

describe('clef choice (§6.9)', () => {
  test('median ranges', () => {
    expect(chooseClef([36, 38, 40])).toBe('bass8vb');
    expect(chooseClef([45, 48, 50])).toBe('bass');
    expect(chooseClef([60, 64, 67])).toBe('treble');
    expect(chooseClef([88, 90, 91])).toBe('treble8va');
  });
});
