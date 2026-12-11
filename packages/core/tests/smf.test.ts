/** Lossless MIDI file reader and writer: round trips of odd files, extra chunks in place, damaged files read as far as they go. */
import { describe, expect, test } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseMidi } from 'midi-file';
import { readMidiFile, writeMidiFile, type MidiFileModel } from '@miditools/core';

const ROOT = decodeURIComponent(new URL('../../..', import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1').replace(/\/$/, '');

const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
const u32 = (n: number) => [(n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255];
const chunk = (id: string, body: number[]) => [...ascii(id), ...u32(body.length), ...body];
const header = (format: number, tracks: number, div: number) => chunk('MThd', [0, format, 0, tracks, (div >> 8) & 255, div & 255]);
const EOT = [0x00, 0xff, 0x2f, 0x00];

/** Every odd thing at once: running status, note-on velocity 0, SysEx in packets, unknown and sequencer-specific meta. */
const oddTrack = [
  0x00, 0xff, 0x03, 0x04, ...ascii('Odd\xe9'),
  0x00, 0xff, 0x51, 0x02, 0x07, 0xa1, // tempo with a wrong length: kept as unknown meta
  0x00, 0xf0, 0x03, 0x43, 0x12, 0x00, // SysEx start, continued in an F7 packet
  0x10, 0xf7, 0x02, 0x34, 0xf7,
  0x00, 0xf7, 0x02, 0xfa, 0xfc, // escape F7: realtime bytes sent as they are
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
  0x00, 0xff, 0x58, 0x04, 0x06, 0x03, 0x24, 0x08, // 6/8
  0x00, 0xff, 0x59, 0x02, 0xfd, 0x01, // key signature: 3 flats, minor
  0x00, 0x90, 0x40, 0x70, 0x00, 0x40, 0x00, // note-on and running-status note-off at the same tick
  0x83, 0x60, 0xff, 0x2f, 0x00, // end of track well after the last event
];
const drumTrack = [0x00, 0x99, 0x24, 0x7f, 0x30, 0x24, 0x00, ...EOT];

const oddFile = (format: number, div: number) => new Uint8Array([...header(format, 2, div), ...chunk('MTrk', oddTrack), ...chunk('MTrk', drumTrack)]);

/** read → write → read gives the same model; and the written bytes equal the input where the input is canonical. */
function expectRoundTrip(bytes: Uint8Array, { identical = true } = {}) {
  const a = readMidiFile(bytes);
  const written = writeMidiFile(a.file);
  const b = readMidiFile(written);
  expect(b.skipped).toEqual([]);
  expect(b.file).toEqual(a.file);
  if (identical) expect(written).toEqual(bytes);
  return a;
}

const FIXTURE_ROOT = join(ROOT, 'tests/fixtures');
/** Every .mid under tests/fixtures, at any depth, as a path relative to it. */
const FIXTURES = (function walk(dir: string): string[] {
  return readdirSync(join(FIXTURE_ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = dir ? `${dir}/${e.name}` : e.name;
    return e.isDirectory() ? walk(rel) : e.name.endsWith('.mid') ? [rel] : [];
  });
})('');

describe('round trip', () => {
  test.each([
    ['PPQ 480', 480],
    ['PPQ 96', 96],
    ['PPQ 960', 960],
    ['SMPTE 25 fps × 40', (256 - 25) * 256 + 40],
    ['SMPTE 29.97 fps × 80', (256 - 29) * 256 + 80],
    ['SMPTE 24 fps × 4', (256 - 24) * 256 + 4],
  ])('odd events at %s come back byte for byte', (_, div) => {
    const { file, skipped } = expectRoundTrip(oddFile(1, div));
    expect(skipped).toEqual([]);
    const evs = file.tracks[0].events.map((e) => e.ev);
    expect(evs.find((e) => e.type === 'trackName')).toMatchObject({ text: 'Odd\xe9' });
    expect(evs.filter((e) => e.type === 'unknownMeta').map((e) => 'metatypeByte' in e && e.metatypeByte)).toEqual([0x51, 0x60]);
    expect(evs.filter((e) => e.type === 'sequencerSpecific')).toEqual([{ meta: true, type: 'sequencerSpecific', data: [0x00, 0x00, 0x41] }]);
    expect(evs.filter((e) => e.type === 'sysEx' || e.type === 'endSysEx')).toEqual([
      { type: 'sysEx', data: [0x43, 0x12, 0x00] },
      { type: 'endSysEx', data: [0x34, 0xf7] },
      { type: 'endSysEx', data: [0xfa, 0xfc] },
    ]);
    expect(evs.filter((e) => e.type === 'noteOff').map((e) => 'byte9' in e && !!e.byte9)).toEqual([true, false, true]);
    expect(evs.find((e) => e.type === 'timeSignature')).toMatchObject({ numerator: 6, denominator: 8 });
    expect(file.tracks[0].end).toBe(file.tracks[0].events.at(-1)!.tick + 0x1e0);
    expect(file.tracks[1].end).toBe(0x30);
    if (div & 0x8000) expect(file.division).toEqual({ fps: 256 - (div >> 8), ticksPerFrame: div & 255 });
    else expect(file.division).toEqual({ ppq: div });
  });

  test('equal-tick order and track order are kept', () => {
    const { file } = expectRoundTrip(oddFile(1, 480));
    const last = file.tracks[0].events.slice(-2).map((e) => [e.tick, e.ev.type]);
    expect(last[0][0]).toBe(last[1][0]);
    expect(last.map((x) => x[1])).toEqual(['noteOn', 'noteOff']);
    expect(file.tracks[1].events[0].ev).toMatchObject({ channel: 9, noteNumber: 0x24 });
  });

  test('a type 0 and a type 2 file keep their type', () => {
    expect(expectRoundTrip(oddFile(0, 480)).file.format).toBe(0);
    expect(expectRoundTrip(oddFile(2, 480)).file.format).toBe(2);
  });

  test('running status is kept where it was used and not invented elsewhere', () => {
    const without = new Uint8Array([...header(0, 1, 480), ...chunk('MTrk', [0x00, 0x90, 0x3c, 0x64, 0x60, 0x90, 0x3c, 0x00, ...EOT])]);
    const withIt = new Uint8Array([...header(0, 1, 480), ...chunk('MTrk', [0x00, 0x90, 0x3c, 0x64, 0x60, 0x3c, 0x00, ...EOT])]);
    expectRoundTrip(without);
    expectRoundTrip(withIt);
    // An event made by hand, without midi-file's `running` flag, gets its own status byte.
    const made: MidiFileModel = {
      format: 0,
      division: { ppq: 480 },
      chunks: [],
      tracks: [{ end: 96, events: [{ tick: 0, ev: { type: 'noteOn', channel: 0, noteNumber: 60, velocity: 100 } }, { tick: 96, ev: { type: 'noteOn', channel: 0, noteNumber: 62, velocity: 100 } }] }],
    };
    expect(Array.from(writeMidiFile(made).subarray(22, 30))).toEqual([0x00, 0x90, 0x3c, 0x64, 0x60, 0x90, 0x3e, 0x64]);
  });

  test('running status across a meta event is read, and written back the standard way', () => {
    const bytes = new Uint8Array([...header(0, 1, 480), ...chunk('MTrk', [0x00, 0x90, 0x3c, 0x64, 0x00, 0xff, 0x06, 0x01, 0x41, 0x60, 0x3c, 0x00, ...EOT])]);
    const { file } = expectRoundTrip(bytes, { identical: false });
    expect(file.tracks[0].events.map((e) => e.ev.type)).toEqual(['noteOn', 'marker', 'noteOff']);
    expect(parseMidi(writeMidiFile(file)).tracks[0]).toHaveLength(4);
  });

  test('midi-file reads what we write', () => {
    const bytes = new Uint8Array([...header(1, 2, 480), ...chunk('MTrk', [0x00, 0xff, 0x51, 0x03, 0x07, 0xa1, 0x20, ...EOT]), ...chunk('MTrk', drumTrack)]);
    const written = writeMidiFile(readMidiFile(bytes).file);
    expect(written).toEqual(bytes);
    const m = parseMidi(written);
    expect(m.tracks).toHaveLength(2);
    expect(m.tracks[0][0]).toMatchObject({ type: 'setTempo', microsecondsPerBeat: 500000 });
  });

  test.each(FIXTURES)('fixture %s comes back byte for byte', (path) => {
    const { skipped } = expectRoundTrip(new Uint8Array(readFileSync(join(FIXTURE_ROOT, path))));
    expect(skipped).toEqual([]);
  });

  test('the fixture walk finds every fixture folder that holds MIDI files', () => {
    for (const dir of ['midas', 'score', 'toolbox']) expect(FIXTURES.filter((f) => f.startsWith(`${dir}/`)).length, dir).toBeGreaterThan(0);
  });
});

describe('extra chunks', () => {
  const t1 = chunk('MTrk', [0x00, 0x90, 0x3c, 0x64, 0x60, 0x80, 0x3c, 0x00, ...EOT]);
  const t2 = chunk('MTrk', drumTrack);
  const xfih = chunk('XFIH', [0x58, 0x46, 0x30, 0x32, 0x00]);
  const xfkm = chunk('XFKM', [0x00, 0xff, 0x07, 0x01, 0x41, ...EOT]);
  const odd = chunk('Zz 9', []);

  test.each([
    ['before the tracks', [xfih, t1, t2], [0]],
    ['between tracks', [t1, xfih, t2], [1]],
    ['after the tracks', [t1, t2, xfih, xfkm], [2, 2]],
    ['everywhere at once', [odd, t1, xfih, t2, xfkm], [0, 1, 2]],
  ])('an XF-like chunk %s stays in place', (_, parts, after) => {
    const bytes = new Uint8Array([...header(1, 2, 480), ...parts.flat()]);
    const { file, skipped } = expectRoundTrip(bytes);
    expect(skipped).toEqual([]);
    expect(file.tracks).toHaveLength(2);
    expect(file.chunks.map((c) => c.afterTrack)).toEqual(after);
  });

  test('a chunk keeps its id and bytes', () => {
    const { file } = expectRoundTrip(new Uint8Array([...header(1, 2, 480), ...t1, ...xfih, ...t2]));
    expect(file.chunks).toEqual([{ id: 'XFIH', data: new Uint8Array([0x58, 0x46, 0x30, 0x32, 0x00]), afterTrack: 1 }]);
  });

  test('a chunk placed after more tracks than there are is written last', () => {
    const { file } = readMidiFile(new Uint8Array([...header(1, 2, 480), ...t1, ...t2, ...xfih]));
    const one = { ...file, tracks: file.tracks.slice(0, 1) };
    const back = readMidiFile(writeMidiFile(one)).file;
    expect(back.tracks).toHaveLength(1);
    expect(back.chunks.map((c) => [c.id, c.afterTrack])).toEqual([['XFIH', 1]]);
  });

  test('a cut-short chunk keeps the bytes that are there', () => {
    const bytes = new Uint8Array([...header(1, 1, 480), ...t1, ...ascii('XFKM'), ...u32(100), 1, 2, 3]);
    const { file, skipped } = readMidiFile(bytes);
    expect(file.chunks).toEqual([{ id: 'XFKM', data: new Uint8Array([1, 2, 3]), afterTrack: 1 }]);
    expect(skipped).toEqual(['The block "XFKM" is cut short; 3 of its 100 bytes were kept.']);
  });
});

describe('damaged files', () => {
  test('a truncated track keeps what was read and says what is missing', () => {
    const cut = oddFile(1, 480).slice(0, 14 + 8 + 60);
    const { file, skipped } = readMidiFile(cut);
    expect(file.tracks).toHaveLength(1);
    expect(file.tracks[0].events.length).toBeGreaterThan(5);
    expect(skipped.join(' ')).toMatch(/Track 1 is cut short/);
    expect(skipped.join(' ')).toMatch(/announces 2 tracks; 1 were found/);
    expectRoundTrip(cut, { identical: false });
  });

  test('a broken event skips the rest of its track only', () => {
    const bytes = new Uint8Array([...header(1, 2, 480), ...chunk('MTrk', [0x00, 0x90, 0x3c, 0x64, 0x10, 0xf4, 0x01, ...EOT]), ...chunk('MTrk', [0x00, 0x91, 0x40, 0x50, ...EOT])]);
    const { file, skipped } = readMidiFile(bytes);
    expect(file.tracks.map((t) => t.events.length)).toEqual([1, 1]);
    expect(skipped).toEqual(['Track 1 has an unknown status byte 0xF4 at byte 27; the rest of that track was skipped.']);
  });

  test('running status without a status byte is damage', () => {
    const { skipped } = readMidiFile(new Uint8Array([...header(0, 1, 480), ...chunk('MTrk', [0x00, 0x3c, 0x64, ...EOT])]));
    expect(skipped[0]).toMatch(/data without a status byte/);
  });

  test('garbage is skipped, a RIFF wrapper is opened and its other chunks left out', () => {
    const body = [...header(1, 1, 480), ...chunk('MTrk', [0x00, 0x90, 0x3c, 0x64, ...EOT]), 0, 0, 0, 0, 0, 0, 0, 0, 0];
    const info = chunk('LIST', ascii('INFOname'));
    const riff = new Uint8Array([...ascii('RIFF'), ...u32(body.length + info.length + 12), ...ascii('RMIDdata'), ...u32(body.length), ...body, ...info]);
    const { file, skipped } = readMidiFile(riff);
    expect(file.tracks[0].events).toHaveLength(1);
    expect(file.chunks).toEqual([]);
    expect(skipped).toEqual([`Ignored ${info.length} bytes of the RIFF wrapper after the MIDI data.`, 'Ignored 9 unreadable bytes at the end of the file.']);
  });

  test('a missing end of track is added', () => {
    const { file, skipped } = readMidiFile(new Uint8Array([...header(0, 1, 480), ...chunk('MTrk', [0x00, 0x90, 0x3c, 0x64, 0x60, 0x80, 0x3c, 0x00])]));
    expect(file.tracks[0].end).toBe(0x60);
    expect(skipped).toEqual(['Track 1 had no end marker; one was added.']);
  });

  test('a time value cut off in the middle is a cut-short track', () => {
    // 0x81 0x80 announces more bytes of the delta time; the track ends before them.
    const r = readMidiFile(new Uint8Array([...header(0, 1, 96), ...chunk('MTrk', [0x00, 0x90, 0x3c, 0x64, 0x81, 0x80])]));
    expect(r.file.tracks[0].events).toHaveLength(1);
    expect(r.skipped.join(' ')).toMatch(/Track 1 is cut short/);
  });

  test('a time value of five bytes is damage (the standard allows four)', () => {
    const r = readMidiFile(new Uint8Array([...header(0, 1, 96), ...chunk('MTrk', [0x00, 0x90, 0x3c, 0x64, 0x81, 0x81, 0x81, 0x81, 0x00, 0x80, 0x3c, 0x00, ...EOT])]));
    expect(r.file.tracks[0].events).toHaveLength(1);
    expect(r.skipped.join(' ')).toMatch(/Track 1 has a broken time value/);
  });

  test('a four-byte time value is read in full', () => {
    const r = readMidiFile(new Uint8Array([...header(0, 1, 96), ...chunk('MTrk', [0xff, 0xff, 0xff, 0x7f, 0x90, 0x3c, 0x64, ...EOT])]));
    expect(r.skipped).toEqual([]);
    expect(r.file.tracks[0].events[0].tick).toBe(0x0fffffff);
  });

  test('a track chunk that claims more bytes than the file has keeps its events', () => {
    const body = [0x00, 0x90, 0x3c, 0x64, 0x10, 0x80, 0x3c, 0x00, ...EOT];
    const bytes = [...header(0, 1, 96), ...ascii('MTrk'), ...u32(body.length + 100), ...body];
    const r = readMidiFile(new Uint8Array(bytes));
    expect(r.file.tracks[0].events).toHaveLength(2);
    expect(r.file.tracks[0].end).toBe(0x10);
  });

  test('a track chunk shorter than its events is cut short there, and the next track is still found', () => {
    const body = [0x00, 0x90, 0x3c, 0x64, 0x10, 0x80, 0x3c, 0x00, ...EOT];
    const bytes = [...header(1, 2, 96), ...ascii('MTrk'), ...u32(6), ...body, ...chunk('MTrk', [0x00, 0x91, 0x40, 0x50, ...EOT])];
    const r = readMidiFile(new Uint8Array(bytes));
    expect(r.file.tracks[0].events).toHaveLength(1);
    expect(r.file.tracks.at(-1)!.events[0].ev).toMatchObject({ type: 'noteOn', channel: 1, noteNumber: 0x40 });
    expect(r.skipped.join(' ')).toMatch(/Track 1 is cut short/);
  });

  test('a header length other than 6 is reported', () => {
    const track = chunk('MTrk', [0x00, 0x90, 0x3c, 0x64, ...EOT]);
    const long = [...ascii('MThd'), ...u32(8), 0, 0, 0, 1, 0, 96, 0xaa, 0xbb, ...track];
    const a = readMidiFile(new Uint8Array(long));
    expect(a.skipped.join(' ')).toMatch(/2 extra bytes/);
    expect(a.file.tracks[0].events).toHaveLength(1);
    const short = [...ascii('MThd'), ...u32(4), 0, 0, 0, 1, 0, 96, ...track];
    expect(readMidiFile(new Uint8Array(short)).skipped.join(' ')).toMatch(/says it is 4 bytes long/);
  });

  test('a file that is not MIDI is refused', () => {
    expect(() => readMidiFile(new TextEncoder().encode('hello, this is text'))).toThrow(/not a MIDI file/);
    expect(() => readMidiFile(new Uint8Array([...ascii('MThd'), 0, 0]))).toThrow(/cut short inside its header/);
  });
});
