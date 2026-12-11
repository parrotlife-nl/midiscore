import { describe, expect, test } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MidiCsvError, readMidiCsv, readMidiFile, writeMidiCsv, writeMidiFile, type MidiFileModel } from '@miditools/core';

const ROOT = decodeURIComponent(new URL('../../..', import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1').replace(/\/$/, '');
const FIXTURE_ROOT = join(ROOT, 'tests/fixtures');
const FIXTURES = (function walk(dir: string): string[] {
  return readdirSync(join(FIXTURE_ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = dir ? `${dir}/${e.name}` : e.name;
    return e.isDirectory() ? walk(rel) : e.name.endsWith('.mid') ? [rel] : [];
  });
})('');

/** What midicsv cannot carry: the running-status flag and extra chunks. */
function withoutCsvGaps(m: MidiFileModel): MidiFileModel {
  return {
    ...m,
    chunks: [],
    tracks: m.tracks.map((t) => ({
      end: t.end,
      events: t.events.map(({ tick, ev }) => {
        const { running: _, ...rest } = ev as typeof ev & { running?: true };
        return { tick, ev: { ...rest, ...('data' in rest ? { data: Array.from(rest.data) } : {}) } as typeof ev };
      }),
    })),
  };
}

// Written by hand in midicsv's own record format (midicsv.5): every record type once.
const SAMPLE = `0, 0, Header, 1, 2, 480
1, 0, Start_track
1, 0, Title_t, "Tempo, track"
1, 0, Copyright_t, "\\251 2026"
1, 0, Text_t, "say ""hi"" \\\\ bye"
1, 0, Sequence_number, 7
1, 0, Tempo, 500000
1, 0, Time_signature, 6, 3, 24, 8
1, 0, Key_signature, -3, "minor"
1, 0, SMPTE_offset, 96, 1, 2, 3, 4
1, 0, Marker_t, "A"
1, 0, Cue_point_t, "cue"
1, 0, Lyric_t, "la"
1, 0, Unknown_meta_event, 96, 2, 1, 2
1, 0, Sequencer_specific, 3, 0, 32, 60
1, 1920, End_track
2, 0, Start_track
2, 0, Instrument_name_t, "Bass"
2, 0, MIDI_port, 1
2, 0, Channel_prefix, 3
2, 0, Program_c, 3, 38
2, 0, Control_c, 3, 7, 100
2, 0, System_exclusive, 5, 65, 16, 66, 18, 247
2, 10, System_exclusive_packet, 2, 1, 247
2, 480, Note_on_c, 3, 36, 100
2, 600, Poly_aftertouch_c, 3, 36, 40
2, 700, Channel_aftertouch_c, 3, 50
2, 800, Pitch_bend_c, 3, 0
2, 900, Note_off_c, 3, 36, 64
2, 960, Note_on_c, 3, 38, 90
2, 1000, Note_on_c, 3, 38, 0
2, 1200, End_track
0, 0, End_of_file
`;

describe('midicsv', () => {
  test('reads every record type of a hand-written file, and writes it back the same', () => {
    const m = readMidiCsv(SAMPLE);
    expect(m.format).toBe(1);
    expect(m.division).toEqual({ ppq: 480 });
    expect(m.chunks).toEqual([]);
    const [t1, t2] = m.tracks;
    expect(t1!.end).toBe(1920);
    expect(t1!.events.map((e) => e.ev)).toEqual([
      { meta: true, type: 'trackName', text: 'Tempo, track' },
      { meta: true, type: 'copyrightNotice', text: '© 2026' },
      { meta: true, type: 'text', text: 'say "hi" \\ bye' },
      { meta: true, type: 'sequenceNumber', number: 7 },
      { meta: true, type: 'setTempo', microsecondsPerBeat: 500000 },
      { meta: true, type: 'timeSignature', numerator: 6, denominator: 8, metronome: 24, thirtyseconds: 8 },
      { meta: true, type: 'keySignature', key: -3, scale: 1 },
      { meta: true, type: 'smpteOffset', frameRate: 30, hour: 0, min: 1, sec: 2, frame: 3, subFrame: 4 },
      { meta: true, type: 'marker', text: 'A' },
      { meta: true, type: 'cuePoint', text: 'cue' },
      { meta: true, type: 'lyrics', text: 'la' },
      { meta: true, type: 'unknownMeta', metatypeByte: 96, data: [1, 2] },
      { meta: true, type: 'sequencerSpecific', data: [0, 32, 60] },
    ]);
    expect(t2!.events.map((e) => [e.tick, e.ev])).toEqual([
      [0, { meta: true, type: 'instrumentName', text: 'Bass' }],
      [0, { meta: true, type: 'portPrefix', port: 1 }],
      [0, { meta: true, type: 'channelPrefix', channel: 3 }],
      [0, { type: 'programChange', channel: 3, programNumber: 38 }],
      [0, { type: 'controller', channel: 3, controllerType: 7, value: 100 }],
      [0, { type: 'sysEx', data: [65, 16, 66, 18, 247] }],
      [10, { type: 'endSysEx', data: [1, 247] }],
      [480, { type: 'noteOn', channel: 3, noteNumber: 36, velocity: 100 }],
      [600, { type: 'noteAftertouch', channel: 3, noteNumber: 36, amount: 40 }],
      [700, { type: 'channelAftertouch', channel: 3, amount: 50 }],
      [800, { type: 'pitchBend', channel: 3, value: -8192 }],
      [900, { type: 'noteOff', channel: 3, noteNumber: 36, velocity: 64 }],
      [960, { type: 'noteOn', channel: 3, noteNumber: 38, velocity: 90 }],
      [1000, { type: 'noteOff', channel: 3, noteNumber: 38, velocity: 0, byte9: true }],
    ]);
    expect(writeMidiCsv(m)).toBe(SAMPLE);
  });

  test('strings are plain ASCII: quotes and backslashes doubled, other bytes as octal', () => {
    const m = readMidiCsv('0, 0, Header, 0, 1, 96\n1, 0, Start_track\n1, 0, Lyric_t, "caf\\351\\012"\n1, 0, End_track\n0, 0, End_of_file\n');
    expect(m.tracks[0]!.events[0]!.ev).toEqual({ meta: true, type: 'lyrics', text: 'café\n' });
    const out = writeMidiCsv(m);
    expect(out).toContain('Lyric_t, "caf\\351\\012"');
    expect(/^[\x0a\x20-\x7e]*$/.test(out)).toBe(true);
  });

  test('typed text beyond Latin-1 is written as its UTF-8 bytes, the same bytes the MIDI file stores', () => {
    const typed = 'Ü→ 🎹';
    const m: MidiFileModel = {
      format: 0,
      division: { ppq: 96 },
      tracks: [{ events: [{ tick: 0, ev: { meta: true, type: 'marker', text: typed } }], end: 0 }],
      chunks: [],
    };
    const out = writeMidiCsv(m);
    const utf8 = [...new TextEncoder().encode(typed)];
    const expected = utf8.map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : '\\' + b.toString(8).padStart(3, '0'))).join('');
    expect(out).toContain(`Marker_t, "${expected}"`);
    expect(out).toContain('\\303\\234\\342\\206\\222 \\360\\237\\216\\271');
    expect(/^[\x0a\x20-\x7e]*$/.test(out)).toBe(true);
    const back = readMidiCsv(out);
    // Read back one byte per character, as readMidiFile reads the same bytes from a MIDI file.
    expect(back.tracks[0]!.events[0]!.ev).toEqual({ meta: true, type: 'marker', text: String.fromCharCode(...utf8) });
    expect(writeMidiFile(back)).toEqual(writeMidiFile(m));
    expect(new TextDecoder().decode(new Uint8Array([...(back.tracks[0]!.events[0]!.ev as { text: string }).text].map((c) => c.charCodeAt(0))))).toBe(typed);
  });

  test('an SMPTE division round-trips through its raw header value', () => {
    const m: MidiFileModel = { format: 0, division: { fps: 25, ticksPerFrame: 40 }, tracks: [{ events: [], end: 0 }], chunks: [] };
    const out = writeMidiCsv(m);
    expect(out.split('\n')[0]).toBe(`0, 0, Header, 0, 1, ${((256 - 25) << 8) | 40}`);
    expect(readMidiCsv(out)).toEqual(m);
  });

  test('comments and blank lines are skipped; CRLF is fine', () => {
    const m = readMidiCsv('# made by hand\r\n0, 0, Header, 0, 1, 96\r\n\r\n; a track\r\n1, 0, Start_track\r\n1, 5, End_track\r\n0, 0, End_of_file\r\n');
    expect(m.tracks).toEqual([{ events: [], end: 5 }]);
  });

  test.each([
    ['1, 0, Start_track\n', /start with a Header/],
    ['0, 0, Header, 0, 1, 96\n1, 0, Start_track\n1, 0, Note_on_c, 16, 60, 1\n', /Line 3 .*channel 16 is outside 0–15/],
    ['0, 0, Header, 0, 1, 96\n1, 0, Start_track\n1, 0, Bogus_c, 1\n', /Line 3 .*unknown record type "Bogus_c"/],
    ['0, 0, Header, 0, 1, 96\n1, 0, Start_track\n1, 0, System_exclusive, 3, 1, 2\n', /length says 3 bytes but 2 follow/],
    ['0, 0, Header, 0, 1, 96\n1, 9, Start_track\n1, 5, Note_on_c, 0, 60, 1\n1, 2, Note_on_c, 0, 60, 0\n', /must not go back/],
    ['0, 0, Header, 0, 2, 96\n1, 0, Start_track\n1, 0, End_track\n0, 0, End_of_file\n', /says 2 tracks but 1/],
    ['0, 0, Header, 0, 1, 96\n1, 0, Start_track\n1, 0, Text_t, "open\n', /no closing quote/],
    ['0, 0, Header, 0, 1, 96\n1, 0, Start_track\n1, 0, End_track\n', /no End_of_file/],
    ['0, 0, Header, 0, 1, 96\n2, 0, Start_track\n', /expected track 1 to start, not 2/],
  ])('refuses a broken file with its line: %#', (text, message) => {
    expect(() => readMidiCsv(text)).toThrow(MidiCsvError);
    expect(() => readMidiCsv(text)).toThrow(message);
  });

  test.each(FIXTURES)('fixture %s: SMF → CSV → model keeps every event', (path) => {
    const { file } = readMidiFile(new Uint8Array(readFileSync(join(FIXTURE_ROOT, path))));
    const back = readMidiCsv(writeMidiCsv(file));
    expect(withoutCsvGaps(back)).toEqual(withoutCsvGaps(file));
    // And the CSV's model is a file the SMF writer can write and read again unchanged.
    expect(withoutCsvGaps(readMidiFile(writeMidiFile(back)).file)).toEqual(withoutCsvGaps(back));
  });

  test('the fixture walk finds the fixtures', () => {
    expect(FIXTURES.length).toBeGreaterThan(50);
  });
});
