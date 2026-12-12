/**
 * Toolbox operation fixtures (tests/fixtures/toolbox/). Input and expected files are both written out by hand from
 * note lists here, with `midi-file`'s writer, so the cases do not depend on the Toolbox's own reader, writer or
 * operations. Set FIXTURES_WRITE=1 when running apps/toolbox/tests/fixtures.test.ts to rewrite the files.
 */
import { writeMidi, type MidiEvent } from 'midi-file';
import type { Step } from '../src/types';

type Ev = [tick: number, e: Record<string, unknown> & { type: string }];
interface Spec {
  format?: 0 | 1;
  ppq?: number;
  tracks: Ev[][];
  /** End-of-track tick per track; defaults to the last event. */
  ends?: number[];
}

export function smf({ format = 1, ppq = 480, tracks, ends = [] }: Spec): Uint8Array {
  const out = tracks.map((evs, ti) => {
    const sorted = evs.map((e, i) => ({ e, i })).sort((a, b) => a.e[0] - b.e[0] || a.i - b.i).map((x) => x.e);
    let last = 0;
    const track = sorted.map(([t, e]) => {
      const d = t - last;
      last = t;
      return { ...e, deltaTime: d } as unknown as MidiEvent;
    });
    track.push({ deltaTime: Math.max(0, (ends[ti] ?? last) - last), meta: true, type: 'endOfTrack' });
    return track;
  });
  return new Uint8Array(writeMidi({ header: { format, numTracks: out.length, ticksPerBeat: ppq }, tracks: out }));
}

const name = (text: string): Ev => [0, { meta: true, type: 'trackName', text }];
const tempo = (t: number, bpm: number): Ev => [t, { meta: true, type: 'setTempo', microsecondsPerBeat: Math.round(60e6 / bpm) }];
const meter = (t: number, n: number, d: number): Ev => [t, { meta: true, type: 'timeSignature', numerator: n, denominator: d, metronome: 24, thirtyseconds: 8 }];
const on = (t: number, ch: number, p: number, v = 90): Ev => [t, { type: 'noteOn', channel: ch, noteNumber: p, velocity: v }];
const off = (t: number, ch: number, p: number): Ev => [t, { type: 'noteOff', channel: ch, noteNumber: p, velocity: 0 }];
const note = (t: number, len: number, ch: number, p: number, v = 90): Ev[] => [on(t, ch, p, v), off(t + len, ch, p)];
const cc = (t: number, ch: number, n: number, v: number): Ev => [t, { type: 'controller', channel: ch, controllerType: n, value: v }];
const program = (t: number, ch: number, n: number): Ev => [t, { type: 'programChange', channel: ch, programNumber: n }];
const bend = (t: number, ch: number, v: number): Ev => [t, { type: 'pitchBend', channel: ch, value: v }];
const sysex = (t: number, data: number[]): Ev => [t, { type: 'sysEx', data }];
const marker = (t: number, text: string): Ev => [t, { meta: true, type: 'marker', text }];
const lyric = (t: number, text: string): Ev => [t, { meta: true, type: 'lyrics', text }];
const port = (p: number): Ev => [0, { meta: true, type: 'portPrefix', port: p }];
const pressure = (t: number, ch: number, amount: number): Ev => [t, { type: 'channelAftertouch', channel: ch, amount }];
const conductor = (bpm = 120): Ev[] => [name('Tempo'), tempo(0, bpm), meter(0, 4, 4)];
const notes = (list: [t: number, len: number, p: number][], ch: number): Ev[] => list.flatMap(([t, len, p]) => note(t, len, ch, p));

export interface ToolboxCase {
  description: string;
  step: Step;
  input: () => Uint8Array;
  /**
   * Further inputs for an operation that takes several files (join), named `<case>-2`, `<case>-3`… and stored as
   * `<case>.input2.mid`, `<case>.input3.mid`…
   */
  more?: () => Uint8Array[];
  /** Expected outputs in order; only the first is stored as `<case>.expected.mid`. */
  expected: () => Uint8Array[];
  /** Extra values for expected.json (`op`, `options`, `notes_total`, `notes_out`, `changed` are added; `outputs` and `warnings` are checked). */
  expect?: Record<string, unknown>;
}

const melody = (shift: number): [number, number, number][] => [[0, 240, 60 + shift], [480, 240, 62 + shift], [960, 480, 64 + shift]];
const drums: [number, number, number][] = [[0, 60, 36], [480, 60, 38], [960, 60, 36]];
const qStarts = (starts: number[], len = 100): [number, number, number][] => starts.map((s, i) => [s, len, [60, 62, 64, 65, 67][i]]);

const splitInput = (): Spec => ({
  tracks: [conductor(), [name('Bass'), ...notes([[0, 240, 40], [480, 240, 43]], 0)], [name('Drums'), ...notes(drums, 9)], [name('Keys'), ...notes([[0, 960, 64]], 1), ...notes([[0, 960, 67]], 2)]],
  ends: [1920, 1920, 1920, 1920],
});

export const toolboxCases: Record<string, ToolboxCase> = {
  'transpose-up-5': {
    description: 'Transpose a melody up 5 semitones; the drum track stays where it is.',
    step: { op: 'transpose', semitones: 5 },
    input: () => smf({ tracks: [conductor(), [name('Lead'), ...notes(melody(0), 0)], [name('Drums'), ...notes(drums, 9)]] }),
    expected: () => [smf({ tracks: [conductor(), [name('Lead'), ...notes(melody(5), 0)], [name('Drums'), ...notes(drums, 9)]] })],
  },
  'quantize-16th': {
    description: 'Quantize starts to 1/16 at full strength; lengths stay.',
    step: { op: 'quantize', grid: '1/16', strength: 100 },
    input: () => smf({ tracks: [conductor(), notes(qStarts([10, 130, 235, 368, 470]), 0)], ends: [0, 1920] }),
    expected: () => [smf({ tracks: [conductor(), notes(qStarts([0, 120, 240, 360, 480]), 0)], ends: [0, 1920] })],
  },
  'quantize-60-percent': {
    description: 'Quantize to 1/16 at 60 % strength: each start moves 60 % of the way to its grid line.',
    step: { op: 'quantize', grid: '1/16', strength: 60 },
    input: () => smf({ tracks: [conductor(), notes(qStarts([10, 130, 235, 368, 470]), 0)], ends: [0, 1920] }),
    expected: () => [smf({ tracks: [conductor(), notes(qStarts([4, 124, 238, 363, 476]), 0)], ends: [0, 1920] })],
  },
  'quantize-triplet': {
    description: 'Quantize to 1/8 triplets (160 ticks at 480 PPQ).',
    step: { op: 'quantize', grid: '1/8T', strength: 100 },
    input: () => smf({ tracks: [conductor(), notes(qStarts([5, 150, 330, 470, 655]), 0)], ends: [0, 1920] }),
    expected: () => [smf({ tracks: [conductor(), notes(qStarts([0, 160, 320, 480, 640]), 0)], ends: [0, 1920] })],
  },
  'fix-stuck-notes': {
    description: 'Notes without a note-off end where the same note starts again, or at the end of the track.',
    step: { op: 'fixStuckNotes' },
    input: () => smf({ tracks: [conductor(), [on(0, 0, 60), on(480, 0, 60), on(960, 0, 64), ...note(0, 240, 0, 67)]], ends: [0, 1920] }),
    expected: () => [smf({ tracks: [conductor(), [on(0, 0, 60), off(480, 0, 60), on(480, 0, 60), off(1920, 0, 60), on(960, 0, 64), off(1920, 0, 64), ...note(0, 240, 0, 67)]], ends: [0, 1920] })],
  },
  'remove-duplicates': {
    description: 'Two notes on the same pitch, channel and tick: the loudest stays.',
    step: { op: 'removeDuplicates' },
    input: () => smf({ tracks: [conductor(), [...note(0, 240, 0, 60, 80), ...note(0, 240, 0, 60, 100), ...note(480, 240, 0, 64, 90), ...note(480, 240, 0, 64, 90), ...note(960, 240, 0, 67)]] }),
    expected: () => [smf({ tracks: [conductor(), [...note(0, 240, 0, 60, 100), ...note(480, 240, 0, 64, 90), ...note(960, 240, 0, 67)]] })],
  },
  'change-channel': {
    description: 'Move channel 1 to channel 3: notes, program, controller and bend; channel 2 stays.',
    step: { op: 'changeChannel', from: 1, to: 3 },
    input: () => smf({ tracks: [conductor(), [name('Lead'), program(0, 0, 81), cc(0, 0, 7, 100), ...notes(melody(0), 0), bend(240, 0, 1000)], [name('Pad'), ...notes([[0, 1920, 48]], 1)]] }),
    expected: () => [smf({ tracks: [conductor(), [name('Lead'), program(0, 2, 81), cc(0, 2, 7, 100), ...notes(melody(0), 2), bend(240, 2, 1000)], [name('Pad'), ...notes([[0, 1920, 48]], 1)]] })],
  },
  'remove-events': {
    description: 'Remove controllers, pitch bend and SysEx; notes, program changes, names and tempo stay.',
    step: { op: 'removeEvents', mode: 'remove', types: ['cc', 'pitchBend', 'sysex'] },
    input: () =>
      smf({ tracks: [[...conductor(), sysex(0, [0x7e, 0x7f, 0x09, 0x01, 0xf7])], [name('Lead'), program(0, 0, 81), cc(0, 0, 7, 100), cc(240, 0, 1, 64), ...notes(melody(0), 0), bend(240, 0, 1000)]] }),
    expected: () => [smf({ tracks: [conductor(), [name('Lead'), program(0, 0, 81), ...notes(melody(0), 0)]] })],
  },
  'convert-type-0-to-1': {
    description: 'A type 0 file becomes a tempo track plus one track per channel.',
    step: { op: 'convertType', to: 1 },
    input: () =>
      smf({ format: 0, tracks: [[name('Song'), tempo(0, 120), meter(0, 4, 4), ...notes(melody(0), 0), program(0, 1, 33), ...notes([[0, 960, 40]], 1), ...notes(drums, 9)]], ends: [1920] }),
    expected: () => [
      smf({
        tracks: [[name('Song'), tempo(0, 120), meter(0, 4, 4)], [name('Channel 1'), ...notes(melody(0), 0)], [name('Channel 2'), program(0, 1, 33), ...notes([[0, 960, 40]], 1)], [name('Channel 10'), ...notes(drums, 9)]],
        ends: [1920, 1920, 1920, 1920],
      }),
    ],
  },
  'extract-track-drums': {
    description: 'Track 3 (unnamed drums on channel 1) on its own, moved to channel 10; the tempo change that sits in track 2 comes along.',
    step: { op: 'extractTrack', track: 3, drums: true },
    input: () => smf({ tracks: [conductor(), [name('Piano'), tempo(960, 90), ...notes(melody(0), 0)], [program(0, 0, 0), ...notes(drums, 0)]], ends: [1920, 1920, 1920] }),
    expected: () => [smf({ tracks: [[...conductor(), tempo(960, 90)], [program(0, 9, 0), ...notes(drums, 9)]], ends: [1920, 1920] })],
  },
  'split-per-channel': {
    description: 'One file per channel, each with the tempo track; a track with two channels is divided between files.',
    step: { op: 'splitPerChannel' },
    input: () => smf(splitInput()),
    expected: () => {
      const s = splitInput();
      const t = s.tracks;
      const only = (evs: Ev[], ch: number) => evs.filter(([, e]) => e.channel === undefined || e.channel === ch);
      return [
        smf({ tracks: [t[0], t[1]], ends: [1920, 1920] }),
        smf({ tracks: [t[0], only(t[3], 1)], ends: [1920, 1920] }),
        smf({ tracks: [t[0], only(t[3], 2)], ends: [1920, 1920] }),
        smf({ tracks: [t[0], t[2]], ends: [1920, 1920] }),
      ];
    },
    expect: {
      outputs: [
        { name: 'split-per-channel-ch1', notes: 2 },
        { name: 'split-per-channel-ch2', notes: 1 },
        { name: 'split-per-channel-ch3', notes: 1 },
        { name: 'split-per-channel-ch10', notes: 3 },
      ],
    },
  },
  'set-tempo': {
    description: 'Replace a tempo change with one tempo; notes keep their ticks.',
    step: { op: 'setTempo', bpm: 120 },
    input: () => smf({ tracks: [[name('Tempo'), tempo(0, 100), meter(0, 4, 4), tempo(1920, 140)], [name('Lead'), ...notes(melody(0), 0)]] }),
    expected: () => [smf({ tracks: [[name('Tempo'), tempo(0, 120), meter(0, 4, 4)], [name('Lead'), ...notes(melody(0), 0)]], ends: [1920] })],
  },

  'fold-to-scale': {
    description: 'Fold into C major: notes outside the scale go to the nearest scale note, ties go down; drums stay.',
    step: { op: 'foldToScale', tonic: 'C', scale: 'major' },
    input: () => smf({ tracks: [conductor(), notes([[0, 240, 61], [240, 240, 63], [480, 240, 64], [720, 240, 66], [960, 240, 70]], 0), [name('Drums'), ...notes(drums, 9)]] }),
    expected: () => [smf({ tracks: [conductor(), notes([[0, 240, 60], [240, 240, 62], [480, 240, 64], [720, 240, 65], [960, 240, 69]], 0), [name('Drums'), ...notes(drums, 9)]] })],
  },
  'limit-range': {
    description: 'Limit to notes 48–72, folding by octaves: 30 → 54, 85 → 61; 60 stays.',
    step: { op: 'limitRange', low: 48, high: 72, mode: 'fold' },
    input: () => smf({ tracks: [conductor(), notes([[0, 240, 30], [480, 240, 60], [960, 240, 85]], 0)] }),
    expected: () => [smf({ tracks: [conductor(), notes([[0, 240, 54], [480, 240, 60], [960, 240, 61]], 0)] })],
  },
  'fix-lengths-legato': {
    description: 'Legato: each note lasts until the next note starts; the last keeps its length.',
    step: { op: 'fixLengths', mode: 'legato' },
    input: () => smf({ tracks: [conductor(), [name('Lead'), ...notes(melody(0), 0)]] }),
    expected: () => [smf({ tracks: [conductor(), [name('Lead'), ...notes([[0, 480, 60], [480, 480, 62], [960, 480, 64]], 0)]] })],
  },
  'map-drums': {
    description: 'Remap drum notes by a table (36 → 35, 38 → 40); the unmapped hi-hat stays and is listed.',
    step: { op: 'mapDrums', map: '36=35, 38=40' },
    input: () => smf({ tracks: [conductor(), [name('Drums'), ...notes([[0, 60, 36], [240, 60, 42], [480, 60, 38]], 9)], [name('Bass'), ...notes([[0, 240, 36]], 0)]] }),
    expected: () => [smf({ tracks: [conductor(), [name('Drums'), ...notes([[0, 60, 35], [240, 60, 42], [480, 60, 40]], 9)], [name('Bass'), ...notes([[0, 240, 36]], 0)]] })],
    expect: { warnings: ['Not in the table, left as they were: 42 Closed Hi-Hat.'] },
  },
  'split-every-bars': {
    description: 'Split a two-bar file every bar; the second part starts with the tempo, meter and track names.',
    step: { op: 'splitEveryBars', bars: 1 },
    input: () => smf({ tracks: [conductor(), [name('Lead'), ...notes([[0, 240, 60], [480, 240, 62], [1920, 240, 64], [2400, 240, 65]], 0)]], ends: [0, 3840] }),
    expected: () => [
      smf({ tracks: [conductor(), [name('Lead'), ...notes([[0, 240, 60], [480, 240, 62]], 0)]], ends: [0, 1920] }),
      smf({ tracks: [conductor(), [name('Lead'), ...notes([[0, 240, 64], [480, 240, 65]], 0)]], ends: [0, 1920] }),
    ],
    expect: { outputs: [{ name: 'split-every-bars-bar1', notes: 2 }, { name: 'split-every-bars-bar2', notes: 2 }] },
  },
  join: {
    description: 'Join two files: the second starts on the bar line after the first ends, with its own tempo; its track names are dropped.',
    step: { op: 'join' },
    input: () => smf({ tracks: [conductor(), [name('A'), ...notes([[0, 240, 60], [480, 240, 62]], 0)]], ends: [0, 1500] }),
    more: () => [smf({ tracks: [conductor(100), [name('B'), ...notes([[0, 240, 64], [960, 240, 65]], 0)]], ends: [0, 1920] })],
    expected: () => [
      smf({ tracks: [[...conductor(), tempo(1920, 100), meter(1920, 4, 4)], [name('A'), ...notes([[0, 240, 60], [480, 240, 62], [1920, 240, 64], [2880, 240, 65]], 0)]], ends: [1920, 3840] }),
    ],
    expect: { outputs: [{ name: 'join-joined', notes: 4 }] },
  },
  'extract-range': {
    description: 'Extract bar 2 with notes cut at the edges: a note sounding into bar 2 starts at 0, one running past it ends at the bar line.',
    step: { op: 'extractRange', from: 2, to: 2, edges: 'cut' },
    input: () => smf({ tracks: [conductor(), [name('Lead'), ...notes([[0, 240, 60], [1800, 240, 62], [2400, 240, 64], [3600, 480, 65], [3840, 240, 67]], 0)]], ends: [0, 5760] }),
    expected: () => [smf({ tracks: [conductor(), [name('Lead'), ...notes([[0, 120, 62], [480, 240, 64], [1680, 240, 65]], 0)]], ends: [0, 1920] })],
  },
  'flatten-tempo': {
    description: 'Flatten 120 → 60 BPM to a constant 120 BPM: notes after the change move so they play at the same moment.',
    step: { op: 'flattenTempo', bpm: 120 },
    input: () => smf({ tracks: [[...conductor(), tempo(1920, 60)], notes([[0, 480, 60], [1920, 480, 62], [2880, 240, 64]], 0)] }),
    expected: () => [smf({ tracks: [conductor(), notes([[0, 480, 60], [1920, 960, 62], [3840, 480, 64]], 0)], ends: [1920, 4320] })],
  },
  'change-ppq': {
    description: 'Change the resolution from 480 to 960 PPQ: every tick doubles.',
    step: { op: 'changePpq', ppq: 960 },
    input: () => smf({ tracks: [conductor(), [name('Lead'), cc(120, 0, 1, 64), ...notes(melody(0), 0)]], ends: [0, 1920] }),
    expected: () => [smf({ ppq: 960, tracks: [conductor(), [name('Lead'), cc(240, 0, 1, 64), ...notes([[0, 480, 60], [960, 480, 62], [1920, 960, 64]], 0)]], ends: [0, 3840] })],
  },
  'thin-cc': {
    description: 'Thin a mod-wheel sweep to one event per 40 ticks, keeping the first, the last and the top of the sweep.',
    step: { op: 'thinCc', ticks: 40 },
    input: () => smf({ tracks: [conductor(), [name('Lead'), ...sweep(() => true), ...notes([[0, 1920, 60]], 0)]] }),
    expected: () => [smf({ tracks: [conductor(), [name('Lead'), ...sweep((i) => [0, 4, 8, 12, 15, 19, 23, 27, 30].includes(i)), ...notes([[0, 1920, 60]], 0)]] })],
  },
  'split-per-port': {
    description: 'One file per MIDI port: a track without a port event plays on port 1, one after a port 2 event on port 2.',
    step: { op: 'splitPerPort' },
    input: () => smf({ tracks: [conductor(), [name('Synth A'), ...notes([[0, 240, 60], [480, 240, 62]], 0)], [name('Synth B'), port(1), ...notes([[0, 480, 48]], 0)]], ends: [1920, 1920, 1920] }),
    expected: () => [
      smf({ tracks: [conductor(), [name('Synth A'), ...notes([[0, 240, 60], [480, 240, 62]], 0)]], ends: [1920, 1920] }),
      smf({ tracks: [conductor(), [name('Synth B'), port(1), ...notes([[0, 480, 48]], 0)]], ends: [1920, 1920] }),
    ],
    expect: { outputs: [{ name: 'split-per-port-port1', notes: 2 }, { name: 'split-per-port-port2', notes: 1 }] },
  },
  'split-per-drum-voice': {
    description: 'One file per drum sound, named after its GM name; the bass track is left out.',
    step: { op: 'splitPerDrumVoice' },
    input: () => smf({ tracks: [conductor(), [name('Drums'), ...notes([[0, 60, 36], [480, 60, 42], [960, 60, 36], [1440, 60, 42]], 9)], [name('Bass'), ...notes([[0, 240, 40]], 0)]], ends: [1920, 1920, 1920] }),
    expected: () => [
      smf({ tracks: [conductor(), [name('Drums'), ...notes([[0, 60, 36], [960, 60, 36]], 9)]], ends: [1920, 1920] }),
      smf({ tracks: [conductor(), [name('Drums'), ...notes([[480, 60, 42], [1440, 60, 42]], 9)]], ends: [1920, 1920] }),
    ],
    expect: { outputs: [{ name: 'split-per-drum-voice-Bass Drum 1', notes: 2 }, { name: 'split-per-drum-voice-Closed Hi-Hat', notes: 2 }] },
  },
  'split-at-markers': {
    description: 'One file per marked section; the chorus starts with the names, tempo, meter, volume and last channel pressure in effect there.',
    step: { op: 'splitAtMarkers' },
    input: () =>
      smf({
        tracks: [
          [...conductor(), marker(0, 'Verse'), marker(1920, 'Chorus')],
          [name('Lead'), cc(0, 0, 7, 100), pressure(240, 0, 50), pressure(720, 0, 30), ...notes([[0, 240, 60], [480, 240, 62], [1920, 240, 64]], 0)],
        ],
        ends: [3840, 3840],
      }),
    expected: () => [
      smf({ tracks: [[...conductor(), marker(0, 'Verse')], [name('Lead'), cc(0, 0, 7, 100), pressure(240, 0, 50), pressure(720, 0, 30), ...notes([[0, 240, 60], [480, 240, 62]], 0)]], ends: [1920, 1920] }),
      smf({ tracks: [[...conductor(), marker(0, 'Chorus')], [name('Lead'), cc(0, 0, 7, 100), pressure(0, 0, 30), ...notes([[0, 240, 64]], 0)]], ends: [1920, 1920] }),
    ],
    expect: { outputs: [{ name: 'split-at-markers-Verse', notes: 2 }, { name: 'split-at-markers-Chorus', notes: 1 }] },
  },
  'split-at-silence': {
    description: 'A silence of 4 beats or more starts a new file, cut on the bar line before the next note.',
    step: { op: 'splitAtSilence', beats: 4 },
    input: () => smf({ tracks: [conductor(), [name('Lead'), ...notes([[0, 480, 60], [480, 480, 62], [3840, 480, 64]], 0)]], ends: [5760, 5760] }),
    expected: () => [
      smf({ tracks: [conductor(), [name('Lead'), ...notes([[0, 480, 60], [480, 480, 62]], 0)]], ends: [3840, 3840] }),
      smf({ tracks: [conductor(), [name('Lead'), ...notes([[0, 480, 64]], 0)]], ends: [1920, 1920] }),
    ],
    expect: { outputs: [{ name: 'split-at-silence-part1', notes: 2 }, { name: 'split-at-silence-part2', notes: 1 }] },
  },
  repeat: {
    description: 'Play a one-bar file twice: tempo, meter, program and notes repeat from bar 2; track names do not.',
    step: { op: 'repeat', times: 2 },
    input: () => smf({ tracks: [conductor(), [name('Lead'), program(0, 0, 5), ...notes([[0, 240, 60], [960, 240, 62]], 0)]], ends: [1920, 1920] }),
    expected: () => [
      smf({
        tracks: [[...conductor(), tempo(1920, 120), meter(1920, 4, 4)], [name('Lead'), program(0, 0, 5), program(1920, 0, 5), ...notes([[0, 240, 60], [960, 240, 62], [1920, 240, 60], [2880, 240, 62]], 0)]],
        ends: [3840, 3840],
      }),
    ],
  },
  humanize: {
    description: 'Humanize by up to ±20 ticks with the default seed 1: each note moves by a fixed amount and keeps its length.',
    step: { op: 'humanize', amount: 20, unit: 'ticks' },
    input: () => smf({ tracks: [conductor(), [name('Lead'), ...notes([[480, 240, 60], [960, 240, 62], [1440, 240, 64], [1920, 240, 65]], 0)]], ends: [0, 3840] }),
    // Shifts +5, -20, +1, +19: round((r * 2 - 1) * 20) for the first four values of the seeded generator rng(1) in ops/util.ts.
    expected: () => [smf({ tracks: [conductor(), [name('Lead'), ...notes([[485, 240, 60], [940, 240, 62], [1441, 240, 64], [1939, 240, 65]], 0)]], ends: [0, 3840] })],
  },
  shift: {
    description: 'Shift one beat later: notes and controllers move, names, tempo and meter stay; tracks get one beat longer.',
    step: { op: 'shift', amount: 1, unit: 'beats' },
    input: () => smf({ tracks: [conductor(), [name('Lead'), cc(0, 0, 7, 100), ...notes(melody(0), 0)]], ends: [1920, 1920] }),
    expected: () => [smf({ tracks: [conductor(), [name('Lead'), cc(480, 0, 7, 100), ...notes([[480, 240, 60], [960, 240, 62], [1440, 480, 64]], 0)]], ends: [2400, 2400] })],
  },
  trim: {
    description: 'Trim to the first note: names, tempo, meter, program, volume and channel pressure move to 0; the marker and lyric before it are left out and counted.',
    step: { op: 'trim', to: 'note' },
    input: () =>
      smf({
        tracks: [
          [...conductor(), marker(0, 'Intro')],
          [name('Lead'), program(0, 0, 5), cc(240, 0, 7, 100), pressure(300, 0, 40), lyric(480, 'la'), ...notes([[960, 240, 60], [1440, 240, 62]], 0)],
        ],
        ends: [2880, 2880],
      }),
    expected: () => [smf({ tracks: [conductor(), [name('Lead'), program(0, 0, 5), cc(0, 0, 7, 100), pressure(0, 0, 40), ...notes([[0, 240, 60], [480, 240, 62]], 0)]], ends: [1920, 1920] })],
    expect: { warnings: ['1 marker and 1 lyric before the cut were left out.'] },
  },
  'insert-silence': {
    description: 'Insert one empty bar at bar 2: later notes move a bar later, a note sounding across the bar line ends where it did.',
    step: { op: 'insertSilence', bar: 2, bars: 1 },
    input: () => smf({ tracks: [conductor(), [name('Lead'), ...notes([[0, 240, 60], [1800, 240, 62], [1920, 240, 64]], 0)]], ends: [3840, 3840] }),
    expected: () => [smf({ tracks: [conductor(), [name('Lead'), ...notes([[0, 240, 60], [1800, 240, 62], [3840, 240, 64]], 0)]], ends: [5760, 5760] })],
  },
  'remove-silence': {
    description: 'Remove bar 2: a note starting inside is removed and listed, a controller inside lands on the cut, later notes move a bar earlier.',
    step: { op: 'removeSilence', bar: 2, bars: 1 },
    input: () => smf({ tracks: [conductor(), [name('Lead'), cc(2000, 0, 1, 64), ...notes([[0, 240, 60], [2400, 240, 62], [3840, 240, 64], [4320, 240, 65]], 0)]], ends: [5760, 5760] }),
    expected: () => [smf({ tracks: [conductor(), [name('Lead'), cc(1920, 0, 1, 64), ...notes([[0, 240, 60], [1920, 240, 64], [2400, 240, 65]], 0)]], ends: [3840, 3840] })],
    expect: { warnings: ['1 note started inside the removed bars and was removed.'] },
  },
  'time-scale': {
    description: 'Half time: every tick doubles, tempo values stay.',
    step: { op: 'timeScale', factor: '2' },
    input: () => smf({ tracks: [conductor(), [name('Lead'), cc(120, 0, 1, 64), ...notes(melody(0), 0)]], ends: [1920, 1920] }),
    expected: () => [smf({ tracks: [conductor(), [name('Lead'), cc(240, 0, 1, 64), ...notes([[0, 480, 60], [960, 480, 62], [1920, 960, 64]], 0)]], ends: [3840, 3840] })],
  },
  'set-meter': {
    description: 'Set 3/4 from bar 2: the 4/4 of bar 1 stays, notes keep their ticks.',
    step: { op: 'setMeter', num: 3, den: '4', bar: 2 },
    input: () => smf({ tracks: [conductor(), [name('Lead'), ...notes(melody(0), 0)]] }),
    expected: () => [smf({ tracks: [[...conductor(), meter(1920, 3, 4)], [name('Lead'), ...notes(melody(0), 0)]] })],
  },
  'rename-tracks': {
    description: 'Rename by track number: track 2 gets a new name, the unnamed track 3 gets one.',
    step: { op: 'renameTracks', mode: 'list', names: '2=Bass; 3=Keys' },
    input: () => smf({ tracks: [conductor(), [name('Track 2'), ...notes([[0, 480, 40]], 0)], notes([[0, 960, 64]], 1)] }),
    expected: () => [smf({ tracks: [conductor(), [name('Bass'), ...notes([[0, 480, 40]], 0)], [name('Keys'), ...notes([[0, 960, 64]], 1)]] })],
  },
  'reorder-tracks': {
    description: 'Reorder to 1, 3, 2: drums before bass; the tempo track stays first.',
    step: { op: 'reorderTracks', order: '1, 3, 2' },
    input: () => smf({ tracks: [conductor(), [name('Bass'), ...notes([[0, 480, 40]], 0)], [name('Drums'), ...notes(drums, 9)]] }),
    expected: () => [smf({ tracks: [conductor(), [name('Drums'), ...notes(drums, 9)], [name('Bass'), ...notes([[0, 480, 40]], 0)]] })],
  },
  'remap-note': {
    description: 'Remap note 36 to 35: both kicks change, the snare and the bass note 40 stay.',
    step: { op: 'remapNote', from: 36, to: 35 },
    input: () => smf({ tracks: [conductor(), [name('Drums'), ...notes(drums, 9)], [name('Bass'), ...notes([[0, 240, 40]], 0)]] }),
    expected: () => [smf({ tracks: [conductor(), [name('Drums'), ...notes([[0, 60, 35], [480, 60, 38], [960, 60, 35]], 9)], [name('Bass'), ...notes([[0, 240, 40]], 0)]] })],
  },
  // Device cases: expected notes written from the profiles (TR-8S default note map: 36 bass drum, 38 snare, 42 closed
  // hi-hat, 46 open hi-hat; no tambourine. TB-3: True Voice range 12–84, monophonic).
  'map-to-device-tr8s': {
    description: 'General MIDI drums to the TR-8S: shared sounds keep their notes, the electric snare (40) goes to the snare by the table change, the tambourine (54) has no TR-8S sound and stays, warned; the bass is not a drum track.',
    step: { op: 'mapToDevice', device: 'tr8s', from: 'gm', close: false, overrides: '40=38' },
    input: () => smf({ tracks: [conductor(), [name('Drums'), ...notes([[0, 60, 36], [240, 60, 42], [480, 60, 40], [720, 60, 46], [960, 60, 54]], 9)], [name('Bass'), ...notes([[0, 240, 40]], 0)]] }),
    expected: () => [smf({ tracks: [conductor(), [name('Drums'), ...notes([[0, 60, 36], [240, 60, 42], [480, 60, 38], [720, 60, 46], [960, 60, 54]], 9)], [name('Bass'), ...notes([[0, 240, 40]], 0)]] })],
    expect: { warnings: ['No sound on the TR-8S for 54 Tambourine: left as it was.'] },
  },
  'map-to-device-tr8s-close': {
    description: 'General MIDI drums to the TR-8S with closest sounds: electric snare 40 → snare 38, floor tom 41 → low tom 43, pedal hi-hat 44 → closed hi-hat 42, tambourine 54 → open hi-hat 46, cowbell 56 → rim shot 37; cabasa 69 has nothing close and stays, warned.',
    step: { op: 'mapToDevice', device: 'tr8s', from: 'gm' },
    input: () => smf({ tracks: [conductor(), [name('Drums'), ...notes([[0, 60, 36], [240, 60, 40], [480, 60, 41], [720, 60, 44], [960, 60, 54], [1200, 60, 56], [1440, 60, 69]], 9)]] }),
    expected: () => [smf({ tracks: [conductor(), [name('Drums'), ...notes([[0, 60, 36], [240, 60, 38], [480, 60, 43], [720, 60, 42], [960, 60, 46], [1200, 60, 37], [1440, 60, 69]], 9)]] })],
  },
  'fit-to-device-tb3': {
    description: 'Fit a bass line to the TB-3: 100 folds down to 76 and 5 up to 17 (range 12–84), the chord at beat 2 keeps its top note 55; the drum track is not sent to the TB-3; every note starts on a 16th and the part is one bar, so timing stays with or without sequencer data.',
    step: { op: 'fitToDevice', device: 'tb3', only: 'all' },
    input: () => smf({ tracks: [conductor(), [name('Bass'), ...notes([[0, 240, 100], [480, 240, 48], [480, 240, 52], [480, 240, 55], [960, 240, 5], [1440, 240, 40]], 0)], [name('Drums'), ...notes(drums, 9)]] }),
    expected: () => [smf({ tracks: [conductor(), [name('Bass'), ...notes([[0, 240, 76], [480, 240, 55], [960, 240, 17], [1440, 240, 40]], 0)], [name('Drums'), ...notes(drums, 9)]] })],
  },
};

/** A mod-wheel sweep every 10 ticks: up to 120 at step 15, back down to 0 at step 30. */
function sweep(keep: (i: number) => boolean): Ev[] {
  return Array.from({ length: 31 }, (_, i) => i).filter(keep).map((i) => cc(i * 10, 0, 1, i <= 15 ? i * 8 : 120 - (i - 15) * 8));
}
