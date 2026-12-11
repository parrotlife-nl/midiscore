/**
 * MIDI file export (proposal §5.7): SMF type 1, one track per channel with track names, tempo, time and key
 * signature. "as notated" from the score model, "as played" from the raw recording with its own timing.
 */
import { buildTimeline, chordText, extractNotes, noteTracks, toTrack, writeSmf, type MidiEvent, type RawRecording, type SmfNote } from '@miditools/core';
import type { ScoreModel } from '../model/score';
import type { ChannelSettings } from '../model/settings';
import { perform } from '../playback/perform';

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

export function exportMidiNotated(score: ScoreModel): Uint8Array {
  const perf = perform(score);
  const notes: SmfNote[] = perf.notes.map((n) => ({ ch: n.channel, pitch: n.pitch, vel: n.vel, start: n.start, end: n.end }));
  const channels = score.parts.map((p) => ({ ch: p.channel ?? 0, name: p.name }));
  const text = score.harmony.map((h) => ({ at: perf.barStarts[h.measure] + (h.at.n * 1920) / h.at.d, text: chordText(h.symbol, score.meta.chordStyle) }));
  const tracks = [conductor(score, perf.barStarts, text), ...noteTracks(notes, channels)];
  return writeSmf(tracks);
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
  return writeSmf(tracks);
}
