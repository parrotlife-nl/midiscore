/** Test helpers: build models directly, and compare files by their events. */
import { pairNotes, trackEnd } from '../src/notes';
import { readMidi } from '../src/smf/read';
import { writeMidi } from '../src/smf/write';
import type { EventData, MidiFileModel, NamedFile, TEvent } from '../src/types';

const sortKeys = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(sortKeys) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys((v as Record<string, unknown>)[k])])) : v;

/** A file's content with equal-tick events in a fixed order: what playback hears, independent of event order at one tick. */
export function canon(f: MidiFileModel) {
  return {
    format: f.format,
    division: f.division,
    tracks: f.tracks.map((t) => ({
      end: trackEnd(t),
      events: t.events.map((e) => `${String(e.tick).padStart(8, '0')} ${JSON.stringify(sortKeys(e.ev))}`).sort(),
    })),
  };
}

/** Through the writer and back: the form a file has after export. */
export const roundTrip = (f: MidiFileModel): MidiFileModel => readMidi(writeMidi(f)).file;

/** Notes as comparable strings, ignoring track and event positions. */
export const noteSet = (f: MidiFileModel): string[] => pairNotes(f).map((n) => `${n.ch}:${n.pitch}:${n.vel}:${n.start}:${n.end}`).sort();

export const ev = (tick: number, e: EventData): TEvent => ({ tick, ev: e });
export const on = (tick: number, ch: number, p: number, v = 90): TEvent => ev(tick, { type: 'noteOn', channel: ch, noteNumber: p, velocity: v });
export const off = (tick: number, ch: number, p: number): TEvent => ev(tick, { type: 'noteOff', channel: ch, noteNumber: p, velocity: 0 });
export const note = (tick: number, len: number, ch: number, p: number, v = 90): TEvent[] => [on(tick, ch, p, v), off(tick + len, ch, p)];
export const named = (text: string): TEvent => ev(0, { meta: true, type: 'trackName', text });
export const tempo = (tick: number, bpm: number): TEvent => ev(tick, { meta: true, type: 'setTempo', microsecondsPerBeat: Math.round(60e6 / bpm) });
export const meter = (tick: number, n: number, d: number): TEvent => ev(tick, { meta: true, type: 'timeSignature', numerator: n, denominator: d, metronome: 24, thirtyseconds: 8 });

/** A busy type 1 file at 480 PPQ: tempo track, a lead with CC and bend, a two-channel keys track and drums. */
export function sampleFile(): NamedFile {
  const lead: TEvent[] = [named('Lead'), ev(0, { type: 'programChange', channel: 0, programNumber: 81 }), ev(0, { type: 'controller', channel: 0, controllerType: 7, value: 100 })];
  for (let i = 0; i < 16; i++) lead.push(...note(i * 240 + (i % 3) * 7, 200, 0, 60 + ((i * 5) % 12), 60 + i * 3));
  lead.push(ev(300, { type: 'pitchBend', channel: 0, value: -2000 }), ev(500, { type: 'noteAftertouch', channel: 0, noteNumber: 62, amount: 30 }));
  const keys = [named('Keys'), ...note(0, 960, 1, 48), ...note(960, 960, 1, 52), ...note(0, 1920, 2, 64), ...note(1920, 1920, 2, 67)];
  const drums = [named('Drums')];
  for (let i = 0; i < 8; i++) drums.push(...note(i * 480, 60, 9, i % 2 ? 38 : 36, 100));
  const sort = (evs: TEvent[]) => evs.map((e, i) => ({ e, i })).sort((a, b) => a.e.tick - b.e.tick || a.i - b.i).map((x) => x.e);
  return {
    name: 'sample',
    file: {
      format: 1,
      division: { ppq: 480 },
      tracks: [
        { events: [named('Tempo'), tempo(0, 110), meter(0, 4, 4), tempo(1920, 120)], end: 3840 },
        { events: sort(lead), end: 3840 },
        { events: sort(keys), end: 3840 },
        { events: sort(drums), end: 3840 },
      ],
    },
  };
}
