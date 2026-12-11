/** Standard MIDI File writing: tick-positioned events into SMF type 1 tracks (480 ticks per quarter). */
import { writeMidi, type MidiEvent } from 'midi-file';

export type { MidiEvent };

/** A note in ticks on a channel, for writing. */
export interface SmfNote {
  ch: number;
  pitch: number;
  vel: number;
  start: number;
  end: number;
}

/** Events at absolute ticks to one track with delta times and an end-of-track; note-offs before note-ons at equal ticks. */
export function toTrack(evs: { t: number; e: MidiEvent }[]): MidiEvent[] {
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

/** One named track per channel holding that channel's notes. */
export function noteTracks(notes: SmfNote[], channels: { ch: number; name: string }[]): MidiEvent[][] {
  return channels.map(({ ch, name }) => {
    const evs: { t: number; e: MidiEvent }[] = [{ t: 0, e: { deltaTime: 0, meta: true, type: 'trackName', text: name } }];
    for (const n of notes.filter((x) => x.ch === ch)) {
      evs.push({ t: n.start, e: { deltaTime: 0, type: 'noteOn', channel: ch, noteNumber: n.pitch, velocity: Math.max(1, Math.min(127, n.vel)) } });
      evs.push({ t: Math.max(n.start + 1, n.end), e: { deltaTime: 0, type: 'noteOff', channel: ch, noteNumber: n.pitch, velocity: 0 } });
    }
    return toTrack(evs);
  });
}

/** SMF type 1 at 480 ticks per quarter. */
export function writeSmf(tracks: MidiEvent[][]): Uint8Array {
  return new Uint8Array(writeMidi({ header: { format: 1, numTracks: tracks.length, ticksPerBeat: 480 }, tracks }));
}
