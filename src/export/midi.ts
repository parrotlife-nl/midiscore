/**
 * MIDI file export (proposal §5.7): SMF type 1, one track per channel with track names, tempo, time and key
 * signature. "as notated" from the score model, "as played" from the raw recording with its own timing.
 */
import { writeMidi, type MidiEvent } from 'midi-file';
import type { RawRecording } from '../model/raw';
import type { ScoreModel } from '../model/score';
import type { ChannelSettings } from '../model/settings';
import { chordText } from '../transcribe/chords';
import { buildTimeline, extractNotes } from '../transcribe/timing';
import { perform } from '../playback/perform';

interface TNote {
  ch: number;
  pitch: number;
  vel: number;
  start: number;
  end: number;
}

function conductor(score: ScoreModel, barStarts: number[], extraText: { at: number; text: string }[]): MidiEvent[] {
  const evs: { t: number; e: MidiEvent }[] = [];
  evs.push({ t: 0, e: { deltaTime: 0, meta: true, type: 'trackName', text: score.meta.title || 'Untitled' } });
  let prevMeter = '';
  score.measures.forEach((m, i) => {
    const t = barStarts[i];
    const mk = `${m.meter.count}/${m.meter.unit}`;
    if (mk !== prevMeter) {
      evs.push({ t, e: { deltaTime: 0, meta: true, type: 'timeSignature', numerator: m.meter.count, denominator: m.meter.unit, metronome: 24, thirtyseconds: 8 } });
      prevMeter = mk;
    }
    if (m.key) evs.push({ t, e: { deltaTime: 0, meta: true, type: 'keySignature', key: m.key.fifths, scale: m.key.mode === 'minor' ? 1 : 0 } });
    if (m.tempo !== undefined) evs.push({ t, e: { deltaTime: 0, meta: true, type: 'setTempo', microsecondsPerBeat: Math.round(60000000 / m.tempo) } });
  });
  for (const x of extraText) evs.push({ t: x.at, e: { deltaTime: 0, meta: true, type: 'text', text: x.text } });
  return toTrack(evs);
}

function toTrack(evs: { t: number; e: MidiEvent }[]): MidiEvent[] {
  evs.sort((a, b) => a.t - b.t || rank(a.e) - rank(b.e));
  const out: MidiEvent[] = [];
  let last = 0;
  for (const x of evs) {
    out.push({ ...x.e, deltaTime: Math.max(0, Math.round(x.t - last)) } as MidiEvent);
    last = Math.max(last, Math.round(x.t));
  }
  out.push({ deltaTime: 0, meta: true, type: 'endOfTrack' });
  return out;
}

const rank = (e: MidiEvent) => (e.type === 'trackName' ? 0 : e.type === 'noteOff' ? 1 : e.type === 'noteOn' ? 2 : 1);

function noteTracks(notes: TNote[], channels: { ch: number; name: string }[]): MidiEvent[][] {
  return channels.map(({ ch, name }) => {
    const evs: { t: number; e: MidiEvent }[] = [{ t: 0, e: { deltaTime: 0, meta: true, type: 'trackName', text: name } }];
    for (const n of notes.filter((x) => x.ch === ch)) {
      evs.push({ t: n.start, e: { deltaTime: 0, type: 'noteOn', channel: ch, noteNumber: n.pitch, velocity: Math.max(1, Math.min(127, n.vel)) } });
      evs.push({ t: Math.max(n.start + 1, n.end), e: { deltaTime: 0, type: 'noteOff', channel: ch, noteNumber: n.pitch, velocity: 0 } });
    }
    return toTrack(evs);
  });
}

export function exportMidiNotated(score: ScoreModel): Uint8Array {
  const perf = perform(score);
  const notes: TNote[] = perf.notes.map((n) => ({ ch: n.channel, pitch: n.pitch, vel: n.vel, start: n.start, end: n.end }));
  const channels = score.parts.map((p) => ({ ch: p.channel ?? 0, name: p.name }));
  const text = score.harmony.map((h) => ({ at: perf.barStarts[h.measure] + (h.at.n * 1920) / h.at.d, text: chordText(h.symbol, score.meta.chordStyle) }));
  const tracks = [conductor(score, perf.barStarts, text), ...noteTracks(notes, channels)];
  return new Uint8Array(writeMidi({ header: { format: 1, numTracks: tracks.length, ticksPerBeat: 480 }, tracks }));
}

/** Raw timing, positions converted to ticks with the same timeline the transcription uses (keeps the micro-timing). */
export function exportMidiPlayed(raw: RawRecording | null, score: ScoreModel, channels: ChannelSettings[], bpm: number): Uint8Array {
  if (!raw) return exportMidiNotated(score);
  const tl = buildTimeline(raw, bpm);
  const notes = extractNotes(raw, tl)
    .filter((n) => n.on >= -240)
    .map((n) => ({ ch: n.ch, pitch: n.pitch, vel: n.vel, start: Math.max(0, n.on), end: Math.max(0, n.off) }));
  const chans = [...new Set(notes.map((n) => n.ch))].sort((a, b) => a - b);
  const named = chans.map((ch) => ({ ch, name: channels.find((c) => c.channel === ch)?.name ?? `Channel ${ch + 1}` }));
  const perf = perform(score);
  const tracks = [conductor(score, perf.barStarts, []), ...noteTracks(notes, named)];
  return new Uint8Array(writeMidi({ header: { format: 1, numTracks: tracks.length, ticksPerBeat: 480 }, tracks }));
}
