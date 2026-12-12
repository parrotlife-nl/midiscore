import { describe, expect, test } from 'vitest';
import * as F from '../../../tests/fixtures/build';
import { file, run } from '../../../tests/helpers';
import { detectKeyChanges } from '../src/transcribe/keychanges';

const MAJOR = [0, 2, 4, 5, 7, 9, 11];
/** Bars of quarter notes walking up and down a key's major scale from its tonic (MIDI pitch class), tonic stressed. */
function bars(tonicPc: number, count: number, startBar: number, phase = 0) {
  const out: { ch: number; p: number; on: number; len: number }[] = [];
  const walk = [0, 2, 4, 0, 1, 3, 5, 4, 6, 4, 2, 0, 3, 1, 6, 0];
  for (let b = 0; b < count; b++)
    for (let q = 0; q < 4; q++) {
      const deg = walk[((b + phase) * 4 + q) % walk.length];
      out.push({ ch: 0, p: 60 + ((tonicPc + MAJOR[deg]) % 12), on: (startBar + b) * 1920 + q * 480, len: 470 });
    }
  return out;
}
const score = (notes: ReturnType<typeof bars>) => run(file(F.smf(notes)), { key: { fifths: 1, mode: 'major' } }).score;
const G = 7;
const Eb = 3;
const A = 9;

describe('key changes (§6.8, phase 3)', () => {
  test('16 bars of G major then 16 of E♭ major: one change, at bar 17', () => {
    const s = score([...bars(G, 16, 0), ...bars(Eb, 16, 16)]);
    const ch = detectKeyChanges(s, { fifths: 1, mode: 'major' });
    expect(ch.map((c) => [c.measure, c.key.fifths])).toEqual([[16, -3]]);
    expect(ch[0].candidates[0]).toMatchObject({ fifths: -3 });
  });

  test('a 4- or 7-bar excursion is not a key change', () => {
    const s = score([...bars(G, 12, 0), ...bars(Eb, 4, 12), ...bars(G, 16, 16)]);
    expect(detectKeyChanges(s, { fifths: 1, mode: 'major' })).toEqual([]);
    const seven = score([...bars(G, 12, 0), ...bars(Eb, 7, 12), ...bars(G, 13, 19)]);
    expect(detectKeyChanges(seven, { fifths: 1, mode: 'major' })).toEqual([]);
  });

  test('there and back: G, then A major for 12 bars, then G again', () => {
    const s = score([...bars(G, 12, 0), ...bars(A, 12, 12), ...bars(G, 12, 24)]);
    expect(detectKeyChanges(s, { fifths: 1, mode: 'major' }).map((c) => [c.measure, c.key.fifths])).toEqual([[12, 3], [24, 1]]);
  });

  test('the same signature throughout, or a piece too short for two windows: nothing proposed', () => {
    expect(detectKeyChanges(score(bars(G, 32, 0)), { fifths: 1, mode: 'major' })).toEqual([]);
    expect(detectKeyChanges(score([...bars(G, 8, 0), ...bars(Eb, 7, 8)]), { fifths: 1, mode: 'major' })).toEqual([]);
  });

  test('an excursion then a drum-only ending: bars without notes have no key and lend none', () => {
    const drums = Array.from({ length: 12 * 4 }, (_, i) => ({ ch: 9, p: 36, on: (20 * 4 + i) * 480, len: 100 }));
    const s = run(file(F.smf([...bars(G, 16, 0), ...bars(Eb, 4, 16), ...drums])), { key: { fifths: 1, mode: 'major' } }).score;
    expect(detectKeyChanges(s, { fifths: 1, mode: 'major' })).toEqual([]);
  });

  test('two changes exactly 8 bars apart, and a last section too short to count', () => {
    const s = score([...bars(G, 12, 0), ...bars(A, 8, 12), ...bars(Eb, 12, 20), ...bars(G, 5, 32)]);
    const ch = detectKeyChanges(s, { fifths: 1, mode: 'major' });
    expect(ch.map((c) => [c.measure, c.key.fifths])).toEqual([[12, 3], [20, -3]]);
    expect(ch[1].measure - ch[0].measure).toBeGreaterThanOrEqual(8);
  });

  test('the proposed key carries its mode: E♭ major, not C minor', () => {
    const s = score([...bars(G, 16, 0), ...bars(Eb, 16, 16)]);
    expect(detectKeyChanges(s, { fifths: 1, mode: 'major' })[0].key).toEqual({ fifths: -3, mode: 'major' });
  });

  test('a 5- to 7-bar move to the neighbouring key D is no change; 8 bars of D are', () => {
    const D = 2;
    // The return to G starts on a bar with a C (walk phase 1): a bar of G, B and D alone fits D as well, and 7 bars
    // of D followed by it are 8 bars that D holds.
    for (const len of [5, 6, 7]) {
      const s = score([...bars(G, 12, 0), ...bars(D, len, 12), ...bars(G, 20 - len, 12 + len, 1)]);
      expect(detectKeyChanges(s, { fifths: 1, mode: 'major' })).toEqual([]);
    }
    const eight = score([...bars(G, 12, 0), ...bars(D, 8, 12), ...bars(G, 12, 20)]);
    expect(detectKeyChanges(eight, { fifths: 1, mode: 'major' }).map((c) => [c.measure, c.key.fifths])).toEqual([[12, 2], [20, 1]]);
  });

  test('7 bars in a new key running into a drum-only ending are no change', () => {
    const drums = Array.from({ length: 8 * 4 }, (_, i) => ({ ch: 9, p: 36, on: (23 * 4 + i) * 480, len: 100 }));
    const s = run(file(F.smf([...bars(G, 16, 0), ...bars(Eb, 7, 16), ...drums])), { key: { fifths: 1, mode: 'major' } }).score;
    expect(detectKeyChanges(s, { fifths: 1, mode: 'major' })).toEqual([]);
  });

  test('drum parts are left out', () => {
    const drums = Array.from({ length: 32 * 4 }, (_, i) => ({ ch: 9, p: 36 + (i % 5), on: i * 480, len: 100 }));
    const s = run(file(F.smf([...bars(G, 32, 0), ...drums])), { key: { fifths: 1, mode: 'major' } }).score;
    expect(detectKeyChanges(s, { fifths: 1, mode: 'major' })).toEqual([]);
  });
});
