/** Reader and writer: lossless round trips of odd files, and damaged files opened as far as they go. */
import { describe, expect, test } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { parseMidi } from 'midi-file';
import { readMidi } from '../src/smf/read';
import { writeMidi } from '../src/smf/write';
import { sampleFile } from './helpers';

const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
const u32 = (n: number) => [(n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255];
const chunk = (id: string, body: number[]) => [...ascii(id), ...u32(body.length), ...body];
const header = (format: number, tracks: number, div: number) => chunk('MThd', [0, format, 0, tracks, (div >> 8) & 255, div & 255]);
const EOT = [0x00, 0xff, 0x2f, 0x00];

/** Every odd thing at once: running status, note-on velocity 0, SysEx in packets, unknown and sequencer-specific meta, a 2-byte time signature. */
const oddTrack = [
  0x00, 0xff, 0x03, 0x04, ...ascii('Odd\xe9'),
  0x00, 0xff, 0x58, 0x02, 0x03, 0x03, // time signature with only two bytes
  0x00, 0xff, 0x51, 0x02, 0x07, 0xa1, // tempo with a wrong length: kept as unknown meta
  0x00, 0xf0, 0x03, 0x43, 0x12, 0x00, // SysEx start, continued in an F7 packet
  0x10, 0xf7, 0x02, 0x34, 0xf7,
  0x00, 0xff, 0x7f, 0x03, 0x00, 0x00, 0x41, // sequencer-specific
  0x00, 0xff, 0x60, 0x02, 0x01, 0x02, // unknown meta type
  0x00, 0x90, 0x3c, 0x64, // note-on
  0x60, 0x3e, 0x50, // running status note-on
  0x60, 0x3c, 0x00, // running status note-on velocity 0 = note-off
  0x00, 0x80, 0x3e, 0x40, // real note-off with release velocity
  0x81, 0x00, 0xe0, 0x00, 0x40, // pitch bend centre after a two-byte delta
  0x00, 0xb0, 0x07, 0x64, 0x00, 0x0a, 0x40, // CC with running status
  0x00, 0xa0, 0x3c, 0x10, 0x00, 0xd0, 0x20, 0x00, 0xc0, 0x05,
  0x00, 0xff, 0x54, 0x05, 0x61, 0x02, 0x03, 0x04, 0x05, // SMPTE offset, 30 fps
  0x00, 0xff, 0x59, 0x02, 0xfd, 0x01, // key signature: 3 flats, minor
  0x83, 0x60, 0xff, 0x2f, 0x00, // end of track well after the last event
];

const oddFile = (format: number, div: number) => new Uint8Array([...header(format, 2, div), ...chunk('MTrk', oddTrack), ...chunk('MTrk', [0x00, 0x99, 0x24, 0x7f, 0x30, 0x24, 0x00, ...EOT])]);

/** read → write → read keeps every event, the format, the division and the track ends. */
function expectRoundTrip(bytes: Uint8Array) {
  const a = readMidi(bytes);
  const b = readMidi(writeMidi(a.file));
  expect(b.skipped).toEqual([]);
  expect(b.file).toEqual(a.file);
  return a;
}

describe('round trip', () => {
  test.each([
    ['PPQ 480', 480],
    ['PPQ 96', 96],
    ['PPQ 960', 960],
    ['SMPTE 25 fps × 40', (256 - 25) * 256 + 40],
    ['SMPTE 29.97 fps × 80', (256 - 29) * 256 + 80],
  ])('odd events at %s', (_, div) => {
    const { file, skipped } = expectRoundTrip(oddFile(1, div));
    expect(skipped).toEqual([]);
    const evs = file.tracks[0].events.map((e) => e.ev);
    expect(evs.find((e) => e.type === 'trackName')).toMatchObject({ text: 'Odd\xe9' });
    expect(evs.filter((e) => e.type === 'unknownMeta').map((e) => 'metatypeByte' in e && e.metatypeByte)).toEqual([0x51, 0x60]);
    expect(evs.filter((e) => e.type === 'noteOff').map((e) => 'byte9' in e && !!e.byte9)).toEqual([true, false]);
    expect(evs.some((e) => e.type === 'endSysEx')).toBe(true);
    expect(evs.some((e) => e.type === 'sequencerSpecific')).toBe(true);
    expect(file.tracks[0].end).toBeGreaterThan(file.tracks[0].events.at(-1)!.tick);
    if (div & 0x8000) expect(file.division).toEqual({ fps: 256 - (div >> 8), ticksPerFrame: div & 255 });
  });

  test('a type 0 file stays type 0', () => {
    expect(expectRoundTrip(oddFile(0, 480)).file.format).toBe(0);
  });

  test('written bytes equal the input for a file written the standard way', () => {
    const bytes = writeMidi(sampleFile().file);
    expect(writeMidi(readMidi(bytes).file)).toEqual(bytes);
    // Another reader agrees (the odd file above keeps a malformed tempo event, which midi-file refuses).
    expect(parseMidi(bytes).tracks).toHaveLength(4);
  });

  test('every fixture in the repository survives a round trip', () => {
    const root = decodeURIComponent(new URL('../../../tests/fixtures', import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1');
    let n = 0;
    for (const dir of ['score', 'toolbox'])
      for (const e of readdirSync(`${root}/${dir}`, { withFileTypes: true }))
        if (e.name.endsWith('.mid')) {
          expectRoundTrip(new Uint8Array(readFileSync(`${root}/${dir}/${e.name}`)));
          n++;
        }
    expect(n).toBeGreaterThan(20);
  });
});

describe('damaged files', () => {
  test('a truncated track keeps what was read and says what is missing', () => {
    const whole = oddFile(1, 480);
    const cut = whole.slice(0, 14 + 8 + 60);
    const { file, skipped } = readMidi(cut);
    expect(file.tracks).toHaveLength(1);
    expect(file.tracks[0].events.length).toBeGreaterThan(5);
    expect(skipped.join(' ')).toMatch(/Track 1 is cut short/);
    expect(skipped.join(' ')).toMatch(/announces 2 tracks; 1 were found/);
    expectRoundTrip(cut);
  });

  test('a broken event skips the rest of its track only', () => {
    const bytes = new Uint8Array([...header(1, 2, 480), ...chunk('MTrk', [0x00, 0x90, 0x3c, 0x64, 0x10, 0xf4, 0x01, ...EOT]), ...chunk('MTrk', [0x00, 0x91, 0x40, 0x50, ...EOT])]);
    const { file, skipped } = readMidi(bytes);
    expect(file.tracks.map((t) => t.events.length)).toEqual([1, 1]);
    expect(skipped).toEqual(['Track 1 has an unknown status byte 0xF4 at byte 27; the rest of that track was skipped.']);
  });

  test('running status without a status byte is damage', () => {
    const { skipped } = readMidi(new Uint8Array([...header(0, 1, 480), ...chunk('MTrk', [0x00, 0x3c, 0x64, ...EOT])]));
    expect(skipped[0]).toMatch(/data without a status byte/);
  });

  test('unknown chunks and garbage are skipped, a RIFF wrapper is opened', () => {
    const body = [...header(1, 1, 480), ...chunk('XFIH', [1, 2, 3]), ...chunk('MTrk', [0x00, 0x90, 0x3c, 0x64, ...EOT]), 0, 0, 0, 0, 0, 0, 0, 0, 0];
    const riff = new Uint8Array([...ascii('RIFF'), ...u32(body.length + 12), ...ascii('RMIDdata'), ...u32(body.length), ...body]);
    const { file, skipped } = readMidi(riff);
    expect(file.tracks[0].events).toHaveLength(1);
    expect(skipped).toEqual(['Skipped a block of unknown type "XFIH".', 'Ignored 9 unreadable bytes at the end of the file.']);
  });

  test('a missing end of track is added', () => {
    const { file, skipped } = readMidi(new Uint8Array([...header(0, 1, 480), ...chunk('MTrk', [0x00, 0x90, 0x3c, 0x64, 0x60, 0x80, 0x3c, 0x00])]));
    expect(file.tracks[0].end).toBe(0x60);
    expect(skipped).toEqual(['Track 1 had no end marker; one was added.']);
  });

  test('a file that is not MIDI is refused', () => {
    expect(() => readMidi(new TextEncoder().encode('hello, this is text'))).toThrow(/not a MIDI file/);
  });
});
