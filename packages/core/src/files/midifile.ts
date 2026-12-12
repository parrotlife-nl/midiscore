/** MIDI file import (proposal §5.8): SMF type 0/1 → RawRecording with exact timing from the file. */
import type { RawEvent, RawRecording, Meter } from '../model/raw';
import { readMidiFile } from './smf/read';
import type { MidiFileModel } from './smf/types';

/**
 * Reads a MIDI file's bytes into a recording. Built on the lossless reader, so unknown chunks (Yamaha XF) and a
 * damaged track's tail do not stop the import; to show what was skipped, call `readMidiFile` and `rawFromMidiFile`.
 */
export function importMidiFile(data: ArrayLike<number>, label?: string): RawRecording {
  return rawFromMidiFile(readMidiFile(data instanceof Uint8Array ? data : Uint8Array.from(data)).file, label);
}

/** The recording a read MIDI file gives: its notes, controllers, programs and bends with the tempo, meter and key maps. */
export function rawFromMidiFile(file: MidiFileModel, label?: string): RawRecording {
  // An SMPTE file has no beat; 480 ticks per quarter keeps its ticks usable as they are.
  const ppq = 'ppq' in file.division ? file.division.ppq : 480;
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
          events.push({ t, bytes: [0x90 | ev.channel, ev.noteNumber, ev.velocity], order: order++ });
          break;
        case 'noteOff':
          chans.add(ev.channel);
          events.push({ t, bytes: [0x80 | ev.channel, ev.noteNumber, ev.velocity], order: order++ });
          break;
        case 'controller':
          events.push({ t, bytes: [0xb0 | ev.channel, ev.controllerType, ev.value], order: order++ });
          break;
        case 'pitchBend': {
          const v = ev.value + 8192;
          events.push({ t, bytes: [0xe0 | ev.channel, v & 0x7f, (v >> 7) & 0x7f], order: order++ });
          break;
        }
        case 'programChange':
          events.push({ t, bytes: [0xc0 | ev.channel, ev.programNumber], order: order++ });
          break;
        default:
          break;
      }
    }
    if (trackName) for (const c of chans) if (!names[c]) names[c] = trackName.trim();
  }
  // note-offs before note-ons at the same tick, so repeated notes pair correctly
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
