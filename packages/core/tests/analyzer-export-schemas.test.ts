import { describe, expect, it } from 'vitest';
import { schemaProblems } from '@miditools/core';

const head = (kind: string) => ({ app: 'miditools', kind, schemaVersion: 1, created: '2026-12-12T10:00:00.000Z', name: 'Jam' });

const bars = () => ({
  ...head('analyzer-bars'),
  keyWindowBars: 4,
  bars: [
    {
      bar: 1,
      startS: 0,
      bpm: 120.02,
      meter: '4/4',
      key: { name: 'A minor', tonic: 'A', mode: 'minor', confidence: 0.82 },
      chords: [{ beat: 1, symbol: 'Am', numeral: 'i' }, { beat: 3, symbol: 'E7', numeral: null }],
      voices: [{ voice: 'in-1:10', name: 'Drums', notes: 16, velocityMean: 96.5, offsetMs: -3.2, spreadMs: 4.1, swingPct: 58.3 }],
    },
    { bar: 2, startS: 2, bpm: null, meter: '4/4', key: null, chords: [], voices: [{ voice: 'in-1:1', name: 'Bass', notes: 0, velocityMean: 0, offsetMs: null, spreadMs: null, swingPct: null }] },
  ],
});

const markers = () => ({
  ...head('analyzer-markers'),
  sessionStartMs: 1234.5,
  markers: [{ id: 1, bar: 3, beat: 2, t: 5000, note: 'rushing', snapshot: { bpm: 121 } }],
});

describe('analyzer-bars.schema.json', () => {
  it('accepts an export, unmeasured figures as null', () => {
    expect(schemaProblems(bars(), 'analyzer-bars.schema.json')).toEqual([]);
  });
  it.each([
    ['a session kind', (x: any) => (x.kind = 'analyzer-session')],
    ['a meter without a unit', (x: any) => (x.bars[0].meter = '4')],
    ['a certainty over 1', (x: any) => (x.bars[0].key.confidence = 82)],
    ['a chord on beat 0', (x: any) => (x.bars[0].chords[0].beat = 0)],
    ['swing over 100 %', (x: any) => (x.bars[0].voices[0].swingPct = 158)],
    ['a missing spread', (x: any) => delete x.bars[0].voices[0].spreadMs],
    ['a fractional note count', (x: any) => (x.bars[0].voices[0].notes = 1.5)],
  ])('refuses %s', (_n, spoil) => {
    const x = bars();
    spoil(x);
    expect(schemaProblems(x, 'analyzer-bars.schema.json')).not.toEqual([]);
  });
});

describe('analyzer-markers.schema.json', () => {
  it('accepts an export, markers shaped as in a session file', () => {
    expect(schemaProblems(markers(), 'analyzer-markers.schema.json')).toEqual([]);
  });
  it.each([
    ['a missing session start', (x: any) => delete x.sessionStartMs],
    ['a marker without its snapshot', (x: any) => delete x.markers[0].snapshot],
    ['a marker at beat 0', (x: any) => (x.markers[0].beat = 0)],
  ])('refuses %s', (_n, spoil) => {
    const x = markers();
    spoil(x);
    expect(schemaProblems(x, 'analyzer-markers.schema.json')).not.toEqual([]);
  });
});
