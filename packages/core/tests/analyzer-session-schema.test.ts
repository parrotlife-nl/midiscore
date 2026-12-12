import { describe, expect, it } from 'vitest';
import { schemaProblems } from '@miditools/core';

const SCHEMA = 'analyzer-session.schema.json';

const session = () => ({
  app: 'miditools',
  kind: 'analyzer-session',
  schemaVersion: 1,
  created: '2026-12-12T10:00:00.000Z',
  raw: { source: 'live', name: 'Jam', events: [{ port: 'in-1', t: 0, bytes: [0x90, 60, 100] }, { port: 'in-1', t: 250.5, bytes: [0x80, 60, 0] }] },
  ports: [{ id: 'in-1', name: 'TR-8S' }],
  voices: [{ voice: 'in-1:10', name: 'Drums' }],
  options: { window: '16', clockPort: null, harmonyOff: [], nominalBpm: 120 },
  dashboard: { layout: { cards: ['tempo'] } },
  markers: [{ id: 1, bar: 3, beat: 1, t: 4000, note: 'drift', snapshot: { bpm: 119.8 } }],
});

describe('analyzer-session.schema.json', () => {
  it('accepts a full session', () => {
    expect(schemaProblems(session(), SCHEMA)).toEqual([]);
  });

  it.each([
    ['a Score project kind', (s: any) => (s.kind = 'score-project')],
    ['another schema version', (s: any) => (s.schemaVersion = 2)],
    ['a date without a time', (s: any) => (s.created = '2026-12-12')],
    ['channel 17', (s: any) => (s.voices[0].voice = 'in-1:17')],
    ['an empty message', (s: any) => (s.raw.events[0].bytes = [])],
    ['a byte over 255', (s: any) => (s.raw.events[0].bytes = [256])],
    ['a negative time', (s: any) => (s.raw.events[0].t = -1)],
    ['an unknown window', (s: any) => (s.options.window = '8')],
    ['a field next to the layout', (s: any) => (s.dashboard.theme = 'dark')],
    ['a marker at bar 0', (s: any) => (s.markers[0].bar = 0)],
    ['a missing snapshot', (s: any) => delete s.markers[0].snapshot],
  ])('refuses %s', (_name, spoil) => {
    const s = session();
    spoil(s);
    expect(schemaProblems(s, SCHEMA)).not.toEqual([]);
  });
});
