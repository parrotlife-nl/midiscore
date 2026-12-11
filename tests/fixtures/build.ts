/** Programmatic fixture recordings (proposal §11). Each builds a Standard MIDI File or a live raw log. */
import { writeMidi, type MidiEvent } from 'midi-file';
import type { RawRecording } from '../../src/model/raw';

export interface N {
  ch: number;
  p: number;
  on: number; // ticks at 480 ppq
  len: number;
  v?: number;
}

export function smf(notes: N[], opts: { bpm?: number; meter?: [number, number]; names?: Record<number, string>; key?: [number, number] } = {}): Uint8Array {
  const chans = [...new Set(notes.map((n) => n.ch))].sort((a, b) => a - b);
  const meta: MidiEvent[] = [
    { deltaTime: 0, meta: true, type: 'setTempo', microsecondsPerBeat: Math.round(60000000 / (opts.bpm ?? 120)) },
    { deltaTime: 0, meta: true, type: 'timeSignature', numerator: opts.meter?.[0] ?? 4, denominator: opts.meter?.[1] ?? 4, metronome: 24, thirtyseconds: 8 },
  ];
  if (opts.key) meta.push({ deltaTime: 0, meta: true, type: 'keySignature', key: opts.key[0], scale: opts.key[1] });
  meta.push({ deltaTime: 0, meta: true, type: 'endOfTrack' });
  const tracks: MidiEvent[][] = [meta];
  for (const ch of chans) {
    const evs: { t: number; e: MidiEvent }[] = [];
    for (const n of notes.filter((x) => x.ch === ch)) {
      evs.push({ t: n.on, e: { deltaTime: 0, type: 'noteOn', channel: ch, noteNumber: n.p, velocity: n.v ?? 90 } });
      evs.push({ t: n.on + n.len, e: { deltaTime: 0, type: 'noteOff', channel: ch, noteNumber: n.p, velocity: 0 } });
    }
    evs.sort((a, b) => a.t - b.t || (a.e.type === 'noteOff' ? -1 : 1));
    const track: MidiEvent[] = [{ deltaTime: 0, meta: true, type: 'trackName', text: opts.names?.[ch] ?? `Ch ${ch + 1}` }];
    let last = 0;
    for (const x of evs) {
      track.push({ ...x.e, deltaTime: x.t - last } as MidiEvent);
      last = x.t;
    }
    track.push({ deltaTime: 0, meta: true, type: 'endOfTrack' });
    tracks.push(track);
  }
  return new Uint8Array(writeMidi({ header: { format: 1, numTracks: tracks.length, ticksPerBeat: 480 }, tracks }));
}

/** Fixture 1: 4/4 drum loop, 2 bars, GM notes, ghost notes and open hi-hat. */
export function drumLoop(): Uint8Array {
  const n: N[] = [];
  for (let bar = 0; bar < 2; bar++) {
    const b = bar * 1920;
    for (let i = 0; i < 8; i++) n.push({ ch: 9, p: i === 7 ? 46 : 42, on: b + i * 240, len: 30, v: i % 2 ? 70 : 90 });
    n.push({ ch: 9, p: 36, on: b, len: 30, v: 100 }, { ch: 9, p: 36, on: b + 960, len: 30, v: 100 }, { ch: 9, p: 36, on: b + 1320, len: 30, v: 100 });
    n.push({ ch: 9, p: 38, on: b + 480, len: 30, v: 100 }, { ch: 9, p: 38, on: b + 1440, len: 30, v: 100 });
    n.push({ ch: 9, p: 38, on: b + 1680 + 120, len: 30, v: 30 }); // ghost
  }
  return smf(n, { names: { 9: 'Drums' } });
}

/** Fixture 2: 16th-note bassline with accents and overlapping (sliding) notes, E minor. */
export function bassline(): Uint8Array {
  const pat = [40, 40, 52, 40, 43, 40, 47, 45, 40, 40, 52, 40, 43, 45, 47, 50];
  const n: N[] = [];
  for (let bar = 0; bar < 2; bar++) {
    pat.forEach((p, i) => {
      const accent = i % 4 === 0;
      // notes 13-15 slide: overlap into the next note
      const slide = i >= 12 && i < 15;
      n.push({ ch: 0, p, on: bar * 1920 + i * 120, len: slide ? 150 : 60, v: accent ? 120 : 80 });
    });
  }
  return smf(n, { names: { 0: 'Bass' } });
}

/** Fixture 3: four-note chord pad with long tied notes across bar lines. Am – F – C – G, each 1.5 bars. */
export function chordPad(): Uint8Array {
  const chords = [
    [57, 60, 64, 67],
    [53, 57, 60, 64],
    [55, 60, 64, 67],
    [55, 59, 62, 67],
  ];
  const n: N[] = [];
  chords.forEach((c, i) => c.forEach((p) => n.push({ ch: 1, p, on: i * 2880, len: 2880 - 10, v: 70 })));
  return smf(n, { names: { 1: 'Pad' } });
}

/** Fixture 4: a 6/8 melody in D major. */
export function sixEight(): Uint8Array {
  // dotted quarter = 720 ticks; 8th = 240
  const mel: [number, number][] = [
    [62, 240], [64, 240], [66, 240], [67, 480], [69, 240],
    [71, 720], [69, 720],
    [67, 240], [66, 240], [64, 240], [62, 720],
    [61, 360], [62, 120], [64, 240], [62, 720],
  ];
  const n: N[] = [];
  let t = 0;
  for (const [p, len] of mel) {
    n.push({ ch: 0, p, on: t, len: len - 20, v: 80 });
    t += len;
  }
  return smf(n, { meter: [6, 8], names: { 0: 'Flute' } });
}

/** Simple deterministic pseudo-random generator for "human" timing. */
function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}

/** Fixture 5: a melody played by hand with swing (≈ 64%) and timing errors. C major, 4 bars of 8ths. */
export function swingMelody(): Uint8Array {
  const r = rng(7);
  const pitches = [60, 62, 64, 65, 67, 65, 64, 62, 60, 64, 67, 72, 71, 67, 65, 62, 64, 65, 67, 69, 71, 72, 74, 72, 72, 71, 69, 67, 65, 64, 62, 60];
  const n: N[] = [];
  pitches.forEach((p, i) => {
    const beat = Math.floor(i / 2);
    const off = i % 2 ? 0.64 * 480 : 0;
    const jitter = (r() - 0.5) * 30;
    const on = Math.max(0, Math.round(beat * 480 + off + jitter));
    const len = i % 2 ? 140 : 250;
    n.push({ ch: 0, p, on, len, v: 70 + Math.round(r() * 20) });
  });
  return smf(n, { names: { 0: 'Sax' } });
}

/** Fixture 6: live recording without clock (BPM 100 + count-in), with small timing errors. */
export function liveNoClock(): RawRecording {
  const r = rng(3);
  const bpm = 100;
  const origin = 1000 + (60000 / bpm) * 4; // count-in of one bar started at t=1000
  const msPerTick = 60000 / bpm / 480;
  const events: { t: number; bytes: number[] }[] = [];
  const mel = [60, 64, 67, 72, 67, 64, 60, 55];
  mel.forEach((p, i) => {
    const on = origin + i * 480 * msPerTick + (r() - 0.5) * 24;
    events.push({ t: on, bytes: [0x90, p, 90] });
    events.push({ t: on + 400 * msPerTick, bytes: [0x80, p, 0] });
  });
  events.sort((a, b) => a.t - b.t);
  return { source: 'live', events, timing: { clock: false, bpm, origin, stop: origin + 8 * 480 * msPerTick + 50 } };
}

/** Live recording with MIDI clock: 2 bars of quarter notes, clock jitter, at 90 BPM. */
export function liveWithClock(): RawRecording {
  const r = rng(11);
  const bpm = 90;
  const pulseMs = 60000 / bpm / 24;
  const events: { t: number; bytes: number[] }[] = [];
  const t0 = 500;
  events.push({ t: t0 - 5, bytes: [0xfa] });
  for (let k = 0; k <= 24 * 8 + 4; k++) events.push({ t: t0 + k * pulseMs + (r() - 0.5) * 2, bytes: [0xf8] });
  const mel = [48, 52, 55, 60, 55, 52, 48, 43];
  mel.forEach((p, i) => {
    const on = t0 + i * 24 * pulseMs + 3;
    events.push({ t: on, bytes: [0x91, p, 100] });
    events.push({ t: on + 20 * pulseMs, bytes: [0x81, p, 0] });
  });
  events.sort((a, b) => a.t - b.t);
  return { source: 'live', events, timing: { clock: true, stop: t0 + 24 * 8 * pulseMs + 30 } };
}

/** Straight 16ths at 120 BPM, 2 bars of a C major arpeggio figure. */
export function straight16ths(): Uint8Array {
  const pat = [60, 64, 67, 72, 71, 67, 65, 62];
  const n: N[] = [];
  for (let i = 0; i < 32; i++) n.push({ ch: 0, p: pat[i % 8], on: i * 120, len: 100, v: 85 });
  return smf(n, { bpm: 120, names: { 0: 'Lead' } });
}

/** One bar of 8th-note triplets, played slightly loose, at 100 BPM. */
export function triplets(): Uint8Array {
  const n: N[] = [];
  for (let i = 0; i < 12; i++) n.push({ ch: 0, p: 60 + (i % 5), on: i * 160 + (i % 2 ? 6 : -4) + 20, len: 140, v: 80 });
  return smf(n, { bpm: 100, names: { 0: 'Lead' } });
}

/** Sequencer-tight 8ths with 58% swing (long:short = 58:42), 2 bars in C major, 96 BPM. */
export function swing58(): Uint8Array {
  const pitches = [60, 62, 64, 65, 67, 69, 71, 72, 72, 71, 69, 67, 65, 64, 62, 60];
  const n: N[] = pitches.map((p, i) => ({ ch: 0, p, on: Math.floor(i / 2) * 480 + (i % 2 ? Math.round(0.58 * 480) : 0), len: i % 2 ? 160 : 240, v: 85 }));
  return smf(n, { bpm: 96, names: { 0: 'Keys' } });
}

/** A melody in E-flat major, with the key signature (-3, major) in the file. */
export function keySignatureEb(): Uint8Array {
  const mel = [63, 65, 67, 68, 70, 72, 74, 75, 74, 72, 70, 68, 67, 65, 63, 58];
  const n: N[] = mel.map((p, i) => ({ ch: 0, p, on: i * 480, len: 460, v: 80 }));
  return smf(n, { bpm: 110, key: [-3, 0], names: { 0: 'Oboe' } });
}

/** Every SMF fixture under tests/fixtures/score/, by case name; fixtures.test.ts keeps the files in step with these. */
export const scoreCases: Record<string, () => Uint8Array> = {
  'drum-loop-ch10': drumLoop,
  'bassline-e-minor': bassline,
  'chord-pad-ties': chordPad,
  'six-eight-d-major': sixEight,
  'swing-melody-64': swingMelody,
  'straight-16ths-120': straight16ths,
  'triplets-8th': triplets,
  'swing-58': swing58,
  'key-signature-eb': keySignatureEb,
};
