/** Raw input (proposal §7): live capture and imported MIDI files both become this. Never modified after capture. */
export interface RawEvent {
  /** ms (live, performance.now() time base) or ticks (file) */
  t: number;
  bytes: number[];
}

export interface RawRecording {
  source: 'live' | 'midifile';
  events: RawEvent[];
  timing: RawTiming;
  /** Track names from a MIDI file, by channel (0-15). */
  names?: Record<number, string>;
  /** File name or take label. */
  label?: string;
}

export interface RawTiming {
  /** true when MIDI clock was received during a live recording */
  clock: boolean;
  /** File resolution (ticks per quarter); only for source "midifile". */
  ppq?: number;
  /** Live without clock: BPM set by the user. */
  bpm?: number;
  /** Live without clock: time (ms) of bar 1 beat 1, after the count-in. */
  origin?: number;
  /** Live with clock: song position (in clock pulses, 24/quarter) at the first clock pulse in the recording. */
  startPulse?: number;
  /** Live with clock, joined a running sequence without Start or Song Position: where the beat falls is estimated from the notes. */
  phaseUnknown?: boolean;
  /** Live: time recording stopped (ms). Notes still held end here. */
  stop?: number;
  /** File: tempo map in file ticks. */
  tempoMap?: { at: number; bpm: number }[];
  meterMap?: { at: number; meter: Meter }[];
  keyMap?: { at: number; fifths: number; mode: 'major' | 'minor' }[];
}

export interface Meter {
  count: number;
  unit: number;
}

export const isClock = (b: number[]) => b[0] === 0xf8;
export const isStart = (b: number[]) => b[0] === 0xfa;
export const isContinue = (b: number[]) => b[0] === 0xfb;
export const isStop = (b: number[]) => b[0] === 0xfc;
export const isSongPosition = (b: number[]) => b[0] === 0xf2;
