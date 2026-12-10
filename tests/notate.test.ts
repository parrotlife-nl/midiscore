import { describe, expect, test } from 'vitest';
import { splitSpan, type BarContext } from '../src/transcribe/notate';

const ctx = (count: number, unit: number, grids?: string[]): BarContext => {
  const length = (count * 1920) / unit;
  const B = unit >= 8 && count % 3 === 0 ? (3 * 1920) / unit : 1920 / unit;
  const beats = [];
  for (let s = 0, i = 0; s < length; s += B, i++) beats.push({ start: s, length: B, grid: grids?.[i] ?? '16' });
  return { meter: { count, unit }, length, beats };
};
const show = (p: ReturnType<typeof splitSpan>) => p.map((x) => `${x.dur.base}${'.'.repeat(x.dur.dots)}${x.dur.tuplet ? 't' : ''}@${x.at}`).join(' ');

describe('note values (§6.5)', () => {
  const c44 = ctx(4, 4);
  test('whole bar is a whole note', () => expect(show(splitSpan(c44, 0, 1920, 'note'))).toBe('1@0'));
  test('dotted half from beat 1', () => expect(show(splitSpan(c44, 0, 1440, 'note'))).toBe('2.@0'));
  test('half on beat 2 does not hide beat 3', () => expect(show(splitSpan(c44, 480, 1440, 'note'))).toBe('4@480 4@960'));
  test('syncopated quarter on the & of 2 is allowed', () => expect(show(splitSpan(c44, 720, 1200, 'note'))).toBe('4@720'));
  test('dotted quarter from beat 1', () => expect(show(splitSpan(c44, 0, 720, 'note'))).toBe('4.@0'));
  test('16th + dotted 8th inside a beat', () => expect(show(splitSpan(c44, 120, 480, 'note'))).toBe('8.@120'));
  test('note across a beat on a 16th position is tied', () => expect(show(splitSpan(c44, 360, 720, 'note'))).toBe('16@360 8@480'));
  test('half on beat 3', () => expect(show(splitSpan(c44, 960, 1920, 'note'))).toBe('2@960'));
  test('drums never use the dotted half', () => expect(show(splitSpan(c44, 0, 1440, 'note', true))).toBe('2@0 4@960'));
});

describe('rests (§6.5)', () => {
  const c44 = ctx(4, 4);
  test('rests start on a multiple of their own length', () => expect(show(splitSpan(c44, 120, 1920, 'rest'))).toBe('16@120 8@240 4@480 2@960'));
  test('no dotted rests in simple meter', () => expect(show(splitSpan(c44, 0, 720, 'rest'))).toBe('4@0 8@480'));
  test('no half rests in compound meters', () => expect(show(splitSpan(ctx(6, 8), 0, 1440, 'rest'))).toBe('4.@0 4.@720'));
  test('compound: dotted quarter rest on the beat', () => expect(show(splitSpan(ctx(6, 8), 240, 1440, 'rest'))).toBe('8@240 8@480 4.@720'));
});

describe('compound meters (§6.3)', () => {
  const c68 = ctx(6, 8);
  test('dotted half fills 6/8', () => expect(show(splitSpan(c68, 0, 1440, 'note'))).toBe('2.@0'));
  test('quarter + 8th inside a beat', () => expect(show(splitSpan(c68, 0, 480, 'note'))).toBe('4@0'));
  test('no quarter across the beat', () => expect(show(splitSpan(c68, 480, 960, 'note'))).toBe('8@480 8@720'));
});

describe('triplets', () => {
  const t = ctx(4, 4, ['8t', '16', '16', '16']);
  test('three triplet 8ths', () => expect(show([...splitSpan(t, 0, 160, 'note'), ...splitSpan(t, 160, 320, 'note'), ...splitSpan(t, 320, 480, 'note')])).toBe('8t@0 8t@160 8t@320'));
  test('quarter triplet + 8th triplet', () => expect(show(splitSpan(t, 0, 320, 'note'))).toBe('4t@0'));
  test('straight value may not end inside a triplet beat', () => expect(show(splitSpan(ctx(4, 4, ['16', '8t', '16', '16']), 0, 640, 'note'))).toBe('4@0 8t@480'));
});
