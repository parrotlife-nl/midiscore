/**
 * MIDI file import (proposal §5.8) through core's lossless, tolerant reader: a file with unknown chunks or a damaged
 * track opens as far as it can be read, and the caller says what was skipped. Local until core's `importMidiFile`
 * reads through `readMidiFile` (asked in #8); then this file goes.
 */
import { readMidiFile, type Meter, type MidiFileModel, type RawEvent, type RawRecording } from '@miditools/core';

/** Reads a Standard MIDI File into a raw recording; throws with a plain message when it is not a MIDI file or is timed in SMPTE frames. */
export function importMidi(data: Uint8Array, label?: string): { raw: RawRecording; skipped: string[] } {
  const { file, skipped } = readMidiFile(data);
  return { raw: rawFromMidiFile(file, label), skipped };
}

export function rawFromMidiFile(file: MidiFileModel, label?: string): RawRecording {
  if (!('ppq' in file.division)) throw new Error('This file counts time in SMPTE frames; Score reads files timed in beats only.');
  const ppq = file.division.ppq;
  const events: (RawEvent & { order: number })[] = [];
  const tempoMap: { at: number; bpm: number }[] = [];
  const meterMap: { at: number; meter: Meter }[] = [];
  const keyMap: { at: number; fifths: number; mode: 'major' | 'minor' }[] = [];
  const names: Record<number, string> = {};
  let order = 0;
  for (const track of file.tracks) {
    let trackName: string | undefined;
    const chans = new Set<number>();
    for (const { tick: t, ev } of track.events) {
      const push = (bytes: number[]) => events.push({ t, bytes, order: order++ });
      switch (ev.type) {
        case 'trackName':
          trackName = ev.text;
          break;
        case 'setTempo':
          tempoMap.push({ at: t, bpm: 60000000 / ev.microsecondsPerBeat });
          break;
        case 'timeSignature':
          meterMap.push({ at: t, meter: { count: ev.numerator, unit: ev.denominator } });
          break;
        case 'keySignature':
          keyMap.push({ at: t, fifths: ev.key, mode: ev.scale === 1 ? 'minor' : 'major' });
          break;
        case 'noteOn':
          chans.add(ev.channel);
          push([0x90 | ev.channel, ev.noteNumber, ev.velocity]);
          break;
        case 'noteOff':
          chans.add(ev.channel);
          push([0x80 | ev.channel, ev.noteNumber, ev.velocity]);
          break;
        case 'controller':
          push([0xb0 | ev.channel, ev.controllerType, ev.value]);
          break;
        case 'pitchBend': {
          const v = ev.value + 8192;
          push([0xe0 | ev.channel, v & 0x7f, (v >> 7) & 0x7f]);
          break;
        }
        case 'programChange':
          push([0xc0 | ev.channel, ev.programNumber]);
          break;
        default:
          break;
      }
    }
    if (trackName) for (const c of chans) if (!names[c]) names[c] = trackName.trim();
  }
  // Note-offs before note-ons at the same tick, so repeated notes pair correctly.
  const isOff = (b: number[]) => (b[0] & 0xf0) === 0x80 || ((b[0] & 0xf0) === 0x90 && b[2] === 0);
  events.sort((a, b) => a.t - b.t || Number(isOff(b.bytes)) - Number(isOff(a.bytes)) || a.order - b.order);
  return {
    source: 'midifile',
    events: events.map(({ t, bytes }) => ({ t, bytes })),
    timing: { clock: false, ppq, tempoMap, meterMap, keyMap },
    names,
    label,
  };
}
