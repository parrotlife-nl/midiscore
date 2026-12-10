/** MIDI file import (proposal §5.8): SMF type 0/1 → RawRecording with exact timing from the file. */
import { parseMidi } from 'midi-file';
import type { RawEvent, RawRecording, Meter } from '../model/raw';

export function importMidiFile(data: ArrayLike<number>, label?: string): RawRecording {
  const midi = parseMidi(data);
  const ppq = midi.header.ticksPerBeat ?? 480;
  const events: (RawEvent & { order: number })[] = [];
  const tempoMap: { at: number; bpm: number }[] = [];
  const meterMap: { at: number; meter: Meter }[] = [];
  const keyMap: { at: number; fifths: number; mode: 'major' | 'minor' }[] = [];
  const names: Record<number, string> = {};
  let order = 0;
  for (const track of midi.tracks) {
    let t = 0;
    let trackName: string | undefined;
    const chans = new Set<number>();
    for (const ev of track) {
      t += ev.deltaTime;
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
