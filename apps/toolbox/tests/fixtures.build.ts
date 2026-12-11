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
const conductor = (bpm = 120): Ev[] => [name('Tempo'), tempo(0, bpm), meter(0, 4, 4)];
const notes = (list: [t: number, len: number, p: number][], ch: number): Ev[] => list.flatMap(([t, len, p]) => note(t, len, ch, p));

export interface ToolboxCase {
  description: string;
  step: Step;
  input: () => Uint8Array;
  /** Expected outputs in order; only the first is stored as `<case>.expected.mid`. */
  expected: () => Uint8Array[];
  /** Extra values for expected.json (`op`, `options`, `notes_total`, `notes_out`, `changed` are added). */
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
};
