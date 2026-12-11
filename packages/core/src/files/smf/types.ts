/** The lossless Standard MIDI File model (Core spec §3, Toolbox proposal §14). */
import type { MidiEvent } from 'midi-file';

/** A MIDI event without its delta: `midi-file`'s event shape, positioned by `tick` instead. */
export type EventData = DistributiveOmit<MidiEvent, 'deltaTime'>;
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** One event at an absolute tick. Events keep file order within a track; equal ticks keep their order. */
export interface TEvent {
  tick: number;
  ev: EventData;
}

/** A track: its events in file order (without the end-of-track event) and the tick of its end-of-track. */
export interface Track {
  events: TEvent[];
  end: number;
}

/** Ticks per quarter, or an SMPTE division kept as found. */
export type Division = { ppq: number } | { fps: number; ticksPerFrame: number };

/**
 * A chunk that is neither the header nor a track (Yamaha XF's `XFIH`/`XFKM`, for instance), kept byte for byte.
 * `afterTrack` is the number of track chunks before it: 0 is right after the header.
 */
export interface ExtraChunk {
  id: string;
  data: Uint8Array;
  afterTrack: number;
}

/**
 * A Standard MIDI File as read, losslessly: format, division, track order, every event (unknown meta, SysEx
 * including divided and escape F7 packets, sequencer-specific), each track's end tick and every unknown chunk in
 * its place. Reading what `writeMidiFile` wrote gives the same model.
 */
export interface MidiFileModel {
  format: 0 | 1 | 2;
  division: Division;
  tracks: Track[];
  chunks: ExtraChunk[];
}
