/**
 * Tolerant, lossless Standard MIDI File reader. Our own parser instead of `midi-file`'s, because that one throws on
 * unknown chunks and reads past the end of a truncated track as garbage; this one keeps what it could read, keeps
 * unknown chunks in place, and says what it skipped. Events come out in `midi-file`'s shapes.
 */
import type { Division, EventData, ExtraChunk, MidiFileModel, TEvent, Track } from './types';

export interface ReadResult {
  file: MidiFileModel;
  /** What could not be read, in plain words; empty for a healthy file. */
  skipped: string[];
}

class CutShort extends Error {}
class Damaged extends Error {}

const ascii = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));
const u32 = (b: Uint8Array, at: number) => ((b[at] << 24) >>> 0) + (b[at + 1] << 16) + (b[at + 2] << 8) + b[at + 3];
const u16 = (b: Uint8Array, at: number) => (b[at] << 8) + b[at + 1];
const hex = (n: number) => `0x${n.toString(16).toUpperCase().padStart(2, '0')}`;

function indexOf(b: Uint8Array, id: string, from: number): number {
  const c = [...id].map((ch) => ch.charCodeAt(0));
  for (let i = from; i + 4 <= b.length; i++) if (b[i] === c[0] && b[i + 1] === c[1] && b[i + 2] === c[2] && b[i + 3] === c[3]) return i;
  return -1;
}

/** Text meta events are bytes; Latin-1 maps each byte to one character, so writing them back is lossless. */
function latin1(data: number[]): string {
  let s = '';
  for (const x of data) s += String.fromCharCode(x);
  return s;
}

const TEXT: Record<number, string> = { 1: 'text', 2: 'copyrightNotice', 3: 'trackName', 4: 'instrumentName', 5: 'lyrics', 6: 'marker', 7: 'cuePoint' };
const SMPTE_RATES = [24, 25, 29, 30] as const;

/** A meta event with an unexpected length is kept as unknown meta, so its bytes survive a round trip. */
function meta(type: number, d: number[]): EventData {
  const unknown = { meta: true, type: 'unknownMeta', metatypeByte: type, data: d } as EventData;
  if (TEXT[type]) return { meta: true, type: TEXT[type], text: latin1(d) } as EventData;
  switch (type) {
    case 0x00: return d.length === 2 ? { meta: true, type: 'sequenceNumber', number: (d[0] << 8) + d[1] } : unknown;
    case 0x20: return d.length === 1 ? { meta: true, type: 'channelPrefix', channel: d[0] } : unknown;
    case 0x21: return d.length === 1 ? { meta: true, type: 'portPrefix', port: d[0] } : unknown;
    case 0x51: return d.length === 3 ? { meta: true, type: 'setTempo', microsecondsPerBeat: (d[0] << 16) + (d[1] << 8) + d[2] } : unknown;
    case 0x54:
      return d.length === 5
        ? { meta: true, type: 'smpteOffset', frameRate: SMPTE_RATES[(d[0] >> 5) & 3], hour: d[0] & 0x1f, min: d[1], sec: d[2], frame: d[3], subFrame: d[4] }
        : unknown;
    // Some old files write only numerator and denominator; the standard click values fill the rest (written back
    // as the full four bytes: same meter, so the model still round-trips).
    case 0x58:
      return d.length === 4 || d.length === 2
        ? { meta: true, type: 'timeSignature', numerator: d[0], denominator: 2 ** d[1], metronome: d[2] ?? 24, thirtyseconds: d[3] ?? 8 }
        : unknown;
    case 0x59: return d.length === 2 ? { meta: true, type: 'keySignature', key: d[0] > 127 ? d[0] - 256 : d[0], scale: d[1] } : unknown;
    case 0x7f: return { meta: true, type: 'sequencerSpecific', data: d };
    default: return unknown;
  }
}

function channelEvent(status: number, d1: number, d2: () => number): EventData {
  const channel = status & 0x0f;
  switch (status >> 4) {
    case 0x8: return { type: 'noteOff', channel, noteNumber: d1, velocity: d2() };
    case 0x9: {
      const velocity = d2();
      // A note-on with velocity 0 is a note-off; byte9 remembers how it was written.
      return velocity === 0 ? { type: 'noteOff', channel, noteNumber: d1, velocity, byte9: true } : { type: 'noteOn', channel, noteNumber: d1, velocity };
    }
    case 0xa: return { type: 'noteAftertouch', channel, noteNumber: d1, amount: d2() };
    case 0xb: return { type: 'controller', channel, controllerType: d1, value: d2() };
    case 0xc: return { type: 'programChange', channel, programNumber: d1 };
    case 0xd: return { type: 'channelAftertouch', channel, amount: d1 };
    default: return { type: 'pitchBend', channel, value: d1 + (d2() << 7) - 0x2000 };
  }
}

/** Reads one track chunk's bytes; on damage it keeps the events before it and names the problem. */
function readTrack(b: Uint8Array, start: number, end: number): { track: Track; problem?: 'cut' | string; trailing: number; noEnd: boolean } {
  let pos = start;
  let tick = 0;
  let status = 0;
  // Whether the previous event was a channel event: running status after meta or SysEx is read, but not flagged,
  // so the writer (which follows the standard there) gives back the same model.
  let chained = false;
  let eot: number | undefined;
  const events: TEvent[] = [];
  const u8 = () => {
    if (pos >= end) throw new CutShort();
    return b[pos++];
  };
  const data = () => {
    const x = u8();
    if (x > 0x7f) throw new Damaged(`a broken event at byte ${pos - 1}`);
    return x;
  };
  const vlq = () => {
    let v = 0;
    for (let i = 0; i < 4; i++) {
      const x = u8();
      v = v * 128 + (x & 0x7f);
      if (!(x & 0x80)) return v;
    }
    throw new Damaged(`a broken time value at byte ${pos - 4}`);
  };
  const bytes = (n: number) => {
    if (pos + n > end) throw new CutShort();
    pos += n;
    return Array.from(b.subarray(pos - n, pos));
  };
  let problem: string | undefined;
  try {
    while (pos < end) {
      const t = tick + vlq();
      let s = u8();
      // Running status is not reset after meta or SysEx: a valid file never relies on that, and some old files
      // do continue the running status across them.
      if (s === 0xff) {
        const type = u8();
        const d = bytes(vlq());
        tick = t;
        chained = false;
        if (type === 0x2f) {
          eot = tick;
          break;
        }
        events.push({ tick, ev: meta(type, d) });
      } else if (s === 0xf0 || s === 0xf7) {
        const d = bytes(vlq());
        tick = t;
        chained = false;
        events.push({ tick, ev: { type: s === 0xf0 ? 'sysEx' : 'endSysEx', data: d } as EventData });
      } else if (s > 0xf0) {
        throw new Damaged(`an unknown status byte ${hex(s)} at byte ${pos - 1}`);
      } else {
        let d1: number;
        const running = s < 0x80;
        if (running) {
          if (!status) throw new Damaged(`data without a status byte at byte ${pos - 1}`);
          d1 = s;
          s = status;
        } else {
          status = s;
          d1 = data();
        }
        const ev = channelEvent(s, d1, data);
        // `midi-file`'s own flag: the writer leaves the status byte out again, so the bytes come back as they were.
        if (running && chained) (ev as { running?: true }).running = true;
        chained = true;
        tick = t;
        events.push({ tick, ev });
      }
    }
  } catch (e) {
    if (e instanceof CutShort) problem = 'cut';
    else if (e instanceof Damaged) problem = e.message;
    else throw e;
  }
  const last = events.length ? events[events.length - 1].tick : 0;
  return { track: { events, end: Math.max(eot ?? 0, last) }, problem, trailing: eot !== undefined ? end - pos : 0, noEnd: eot === undefined && !problem };
}

/**
 * Reads a Standard MIDI File (also inside a RIFF RMID wrapper) as far as it goes. Throws only when there is no
 * MIDI header at all; everything else that is wrong is listed in `skipped`. Chunks other than tracks are kept in
 * `chunks`, at their position among the tracks.
 */
export function readMidiFile(input: Uint8Array): ReadResult {
  const skipped: string[] = [];
  const at = indexOf(input.subarray(0, 4096), 'MThd', 0);
  if (at < 0) throw new Error('This is not a MIDI file: it has no MIDI header.');
  let bytes = input;
  // In an RMID file the MIDI data is the RIFF `data` chunk; RIFF chunks after it (LIST INFO) are not MIDI chunks.
  if (at >= 20 && ascii(input, 0, 4) === 'RIFF' && ascii(input, at - 8, 4) === 'data') {
    const stop = at + u32(input, at - 4);
    if (stop < input.length) {
      skipped.push(`Ignored ${input.length - stop} bytes of the RIFF wrapper after the MIDI data.`);
      bytes = input.subarray(0, stop);
    }
  }
  if (at + 14 > bytes.length) throw new Error('This MIDI file is cut short inside its header.');
  const hlen = u32(bytes, at + 4);
  let format = u16(bytes, at + 8) as 0 | 1 | 2;
  const declared = u16(bytes, at + 10);
  const div = u16(bytes, at + 12);
  if (format > 2) {
    skipped.push(`The file says it is type ${format}, which does not exist; it was read as type 1.`);
    format = 1;
  }
  if (hlen > 6) skipped.push(`The header has ${hlen - 6} extra bytes; they were ignored.`);
  else if (hlen < 6) skipped.push(`The header says it is ${hlen} bytes long; a MIDI header is 6, and 6 were read.`);
  let division: Division;
  if (div & 0x8000) division = { fps: 256 - (div >> 8), ticksPerFrame: div & 0xff };
  else if (div === 0) {
    skipped.push('The file gives no resolution; 480 ticks per quarter was used.');
    division = { ppq: 480 };
  } else division = { ppq: div };

  const tracks: Track[] = [];
  const chunks: ExtraChunk[] = [];
  let pos = at + 8 + Math.max(6, hlen);
  while (pos + 8 <= bytes.length) {
    const id = ascii(bytes, pos, 4);
    const len = u32(bytes, pos + 4);
    if (id !== 'MTrk') {
      if (/^[\x20-\x7e]{4}$/.test(id)) {
        const end = Math.min(pos + 8 + len, bytes.length);
        if (pos + 8 + len > bytes.length) skipped.push(`The block "${id}" is cut short; ${end - pos - 8} of its ${len} bytes were kept.`);
        chunks.push({ id, data: bytes.slice(pos + 8, end), afterTrack: tracks.length });
        pos += 8 + len;
        continue;
      }
      const next = indexOf(bytes, 'MTrk', pos + 1);
      skipped.push(next < 0 ? `Ignored ${bytes.length - pos} unreadable bytes at the end of the file.` : `Skipped ${next - pos} unreadable bytes at byte ${pos}.`);
      if (next < 0) break;
      pos = next;
      continue;
    }
    const start = pos + 8;
    const end = Math.min(start + len, bytes.length);
    const n = tracks.length + 1;
    const r = readTrack(bytes, start, end);
    tracks.push(r.track);
    if (r.problem === 'cut' || (start + len > bytes.length && r.noEnd))
      skipped.push(`Track ${n} is cut short: ${r.track.events.length} events were read, the rest is missing.`);
    else if (r.problem) skipped.push(`Track ${n} has ${r.problem}; the rest of that track was skipped.`);
    else if (r.noEnd) skipped.push(`Track ${n} had no end marker; one was added.`);
    if (r.trailing > 0) skipped.push(`Track ${n} has ${r.trailing} bytes after its end marker; they were ignored.`);
    pos = start + len;
  }
  if (pos < bytes.length && pos + 8 > bytes.length) skipped.push(`Ignored ${bytes.length - pos} unreadable bytes at the end of the file.`);
  if (tracks.length !== declared) skipped.push(`The header announces ${declared} tracks; ${tracks.length} were found.`);
  if (!tracks.length) tracks.push({ events: [], end: 0 });
  return { file: { format, division, tracks, chunks }, skipped };
}
