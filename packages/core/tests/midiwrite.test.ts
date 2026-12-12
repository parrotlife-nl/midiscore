import { describe, expect, test } from 'vitest';
import { noteTracks, toTrack, writeSmf } from '@miditools/core';

const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
const u32 = (n: number) => [(n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255];
const mtrk = (body: number[]) => [...ascii('MTrk'), ...u32(body.length), ...body];

describe('noteTracks, toTrack and writeSmf, byte for byte', () => {
  test('one named track per channel, notes on that channel, note-off before note-on at equal ticks', () => {
    const notes = [
      { ch: 9, pitch: 36, vel: 100, start: 0, end: 240 },
      { ch: 0, pitch: 60, vel: 90, start: 0, end: 480 },
      { ch: 0, pitch: 62, vel: 200, start: 480, end: 480 },
    ];
    const tracks = [
      toTrack([{ t: 0, e: { meta: true, type: 'setTempo', microsecondsPerBeat: 500000 } }]),
      ...noteTracks(notes, [{ ch: 0, name: 'Bass' }, { ch: 9, name: 'Drums' }]),
    ];
    const bytes = [...writeSmf(tracks)];
    expect(bytes).toEqual([
      // MThd: format 1, 3 tracks, 480 ticks per quarter
      ...ascii('MThd'), 0, 0, 0, 6, 0, 1, 0, 3, 0x01, 0xe0,
      // Conductor: tempo 120, end of track
      ...mtrk([0x00, 0xff, 0x51, 3, 0x07, 0xa1, 0x20, 0x00, 0xff, 0x2f, 0x00]),
      // Channel 1 "Bass": C4 for a beat; D4 at 480 lasts at least one tick, velocity clamped to 127;
      // the C4 note-off comes before the D4 note-on at tick 480.
      ...mtrk([
        0x00, 0xff, 0x03, 4, ...ascii('Bass'),
        0x00, 0x90, 60, 90,
        0x83, 0x60, 0x80, 60, 0,
        0x00, 0x90, 62, 127,
        0x01, 0x80, 62, 0,
        0x00, 0xff, 0x2f, 0x00,
      ]),
      // Channel 10 "Drums": only the channel-10 note.
      ...mtrk([
        0x00, 0xff, 0x03, 5, ...ascii('Drums'),
        0x00, 0x99, 36, 100,
        0x81, 0x70, 0x89, 36, 0,
        0x00, 0xff, 0x2f, 0x00,
      ]),
    ]);
  });

  test('toTrack sorts by tick, rounds ticks, and ends at its last event', () => {
    const t = toTrack([
      { t: 10.4, e: { type: 'noteOn', channel: 2, noteNumber: 64, velocity: 1 } },
      { t: 10.4, e: { type: 'noteOff', channel: 2, noteNumber: 60, velocity: 0 } },
      { t: 0, e: { meta: true, type: 'trackName', text: 'x' } },
    ]);
    expect(t.events.map((e) => [e.tick, e.ev.type])).toEqual([[0, 'trackName'], [10, 'noteOff'], [10, 'noteOn']]);
    expect(t.end).toBe(10);
  });
});
