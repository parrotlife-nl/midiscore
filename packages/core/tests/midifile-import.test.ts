import { describe, expect, test } from 'vitest';
import { importMidiFile, rawFromMidiFile, readMidiFile } from '@miditools/core';

const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
const u32 = (n: number) => [(n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255];
const chunk = (id: string, body: number[]) => [...ascii(id), ...u32(body.length), ...body];
const header = (tracks: number) => chunk('MThd', [0, 1, 0, tracks, 0x01, 0xe0]);
// Tempo 120, a C4 for one beat, end of track.
const notes = [0x00, 0xff, 0x51, 3, 0x07, 0xa1, 0x20, 0x00, 0x90, 60, 100, 0x83, 0x60, 0x80, 60, 0, 0x00, 0xff, 0x2f, 0x00];

describe('importMidiFile on the lossless reader', () => {
  test('reads notes and tempo as before', () => {
    const raw = importMidiFile(new Uint8Array([...header(1), ...chunk('MTrk', notes)]), 'take');
    expect(raw.label).toBe('take');
    expect(raw.timing).toMatchObject({ ppq: 480, tempoMap: [{ at: 0, bpm: 120 }] });
    expect(raw.events).toEqual([{ t: 0, bytes: [0x90, 60, 100] }, { t: 480, bytes: [0x80, 60, 0] }]);
  });

  test('an unknown chunk (Yamaha XF) and a cut-off track no longer stop the import', () => {
    const xf = chunk('XFIH', [1, 2, 3, 4]);
    const cut = chunk('MTrk', notes).slice(0, 8 + 12); // length says 20 bytes, only the note-on is there
    const bytes = [...header(2), ...chunk('MTrk', notes), ...xf, ...cut];
    const raw = importMidiFile(bytes);
    expect(raw.events.filter((e) => (e.bytes[0]! & 0xf0) === 0x90)).toHaveLength(2);
    expect(readMidiFile(new Uint8Array(bytes)).skipped.length).toBeGreaterThan(0);
  });

  test('rawFromMidiFile takes an already-read model', () => {
    const { file } = readMidiFile(new Uint8Array([...header(1), ...chunk('MTrk', notes)]));
    expect(rawFromMidiFile(file).events).toHaveLength(2);
  });
});
