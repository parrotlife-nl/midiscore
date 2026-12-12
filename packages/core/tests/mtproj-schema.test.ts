import { describe, expect, it } from 'vitest';
import { schemaProblems } from '@miditools/core';

const project = (device?: unknown) => ({
  app: 'miditools',
  kind: 'score-project',
  schemaVersion: 1,
  created: '2026-12-12T10:00:00.000Z',
  raw: null,
  channels: [{ channel: 9, name: 'Drums', drum: true, visible: true, order: 0, grandStaff: false, ...(device === undefined ? {} : { device }) }],
  settings: {},
  userOrdered: false,
  score: null,
});

describe('mtproj.schema.json channel device', () => {
  it('accepts a channel without a device (General MIDI) and with a profile id', () => {
    expect(schemaProblems(project(), 'mtproj.schema.json')).toEqual([]);
    expect(schemaProblems(project('tr8s'), 'mtproj.schema.json')).toEqual([]);
  });
  it.each([['TR-8S'], [''], [42]])('refuses %j as a device', (d) => {
    expect(schemaProblems(project(d), 'mtproj.schema.json')).not.toEqual([]);
  });
});
