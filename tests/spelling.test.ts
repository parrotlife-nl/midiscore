import { describe, expect, test } from 'vitest';
import { detectKey, spell, respell, keyName } from '../src/transcribe/spelling';
import { chooseClef } from '../src/transcribe/clef';
import { parseChord, chordText } from '../src/transcribe/chords';
import * as F from './fixtures/build';
import { run, file } from './helpers';
import { layoutAccidentals } from '../src/transcribe/spelling';

const s = (p: number, f: number, mode: 'major' | 'minor' = 'major', dir = 0) => {
  const x = spell(p, { fifths: f, mode }, dir);
  return `${x.step}${x.alter > 0 ? '#' : x.alter < 0 ? 'b' : ''}${x.octave}`;
};

describe('key detection (§6.8)', () => {
  test('C major scale', () => {
    const h = [5, 0, 3, 0, 4, 3, 0, 4, 0, 3, 0, 2];
    expect(detectKey(h)[0]).toMatchObject({ fifths: 0, mode: 'major' });
  });
  test('A minor with a runner-up', () => {
    const h = [3, 0, 2, 0, 4, 2, 0, 1, 1, 6, 0, 2];
    const k = detectKey(h);
    expect(k[0]).toMatchObject({ fifths: 0, mode: 'minor' });
    expect(k).toHaveLength(2);
    expect(keyName(k[0])).toBe('A minor');
  });
});

describe('spelling (§6.8)', () => {
  test('scale notes use the key letters', () => {
    expect(s(66, 1)).toBe('F#4');
    expect(s(70, -1)).toBe('Bb4');
    expect(s(61, 7)).toBe('C#4');
  });
  test('chromatic notes follow direction in C', () => {
    expect(s(61, 0, 'major', 1)).toBe('C#4');
    expect(s(61, 0, 'major', -1)).toBe('Db4');
  });
  test('raised 7th in minor (D minor leading tone is C#)', () => expect(s(61, -1, 'minor')).toBe('C#4'));
  test('B# / Cb octave numbers', () => {
    expect(s(60, 7, 'major')).toBe('B#3');
    expect(s(59, -7, 'major')).toBe('Cb4');
  });
  test('respell F# ↔ Gb', () => {
    const r = respell(66, { step: 'F', alter: 1, octave: 4 });
    expect(r).toEqual({ step: 'G', alter: -1, octave: 4 });
  });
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

describe('chord symbol parsing', () => {
  test.each(['Am7', 'F/C', 'Gsus4', 'Bbmaj7', 'C#m7b5', 'Edim7', 'Cadd9', 'D'])('%s', (t) => {
    const c = parseChord(t)!;
    expect(c).not.toBeNull();
    expect(chordText(c, 'standard').replace('♭', 'b').replace('♯', '#').replace('m7b5', 'm7b5')).toBe(t);
  });
  test('rejects nonsense', () => expect(parseChord('Hello')).toBeNull());
});
