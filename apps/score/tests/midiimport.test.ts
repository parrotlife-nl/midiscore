import { describe, expect, test } from 'vitest';
import { importMidiFile, readMidiFile, writeMidiFile } from '@miditools/core';
import { bassline } from '../../../tests/fixtures/build';
import { importMidi } from '../src/midiimport';

describe('MIDI import through the lossless reader', () => {
  test('a healthy file gives the same raw recording as core’s importMidiFile', () => {
    const bytes = bassline();
    const { raw, skipped } = importMidi(bytes, 'bassline.mid');
    expect(skipped).toEqual([]);
    expect(raw).toEqual(importMidiFile(bytes, 'bassline.mid'));
  });

  test('a file with unknown chunks (Yamaha XF) opens with its notes', () => {
    const { file } = readMidiFile(bassline());
    file.chunks = [{ id: 'XFIH', data: new Uint8Array([1, 2, 3]), afterTrack: 0 }, { id: 'XFKM', data: new Uint8Array([4]), afterTrack: file.tracks.length }];
    const { raw, skipped } = importMidi(writeMidiFile(file));
    expect(skipped).toEqual([]);
    expect(raw.events).toEqual(importMidiFile(bassline()).events);
  });

  test('a file cut short opens as far as it can be read and says what was skipped', () => {
    const bytes = bassline();
    const { raw, skipped } = importMidi(bytes.subarray(0, bytes.length - 20));
    expect(skipped.length).toBeGreaterThan(0);
    expect(raw.events.length).toBeGreaterThan(0);
  });

  test('an SMPTE-timed file is refused with a plain message', () => {
    const { file } = readMidiFile(bassline());
    file.division = { fps: 25, ticksPerFrame: 40 };
    expect(() => importMidi(writeMidiFile(file))).toThrow(/SMPTE/);
  });
});
