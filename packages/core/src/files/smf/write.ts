/**
 * Standard MIDI File writer for the lossless model. Our own instead of `midi-file`'s writer because that one copies
 * the whole track buffer for every multi-byte value (slow on big files), cannot write absolute ticks and drops
 * unknown chunks.
 */
import type { EventData, MidiFileModel, TEvent } from './types';

const TEXT_TYPES: Record<string, number> = { text: 1, copyrightNotice: 2, trackName: 3, instrumentName: 4, lyrics: 5, marker: 6, cuePoint: 7 };
const SMPTE_BITS: Record<number, number> = { 24: 0, 25: 1, 29: 2, 30: 3 };

/** A growable byte buffer: number[] costs 8 bytes per MIDI byte, which matters for batches of large files. */
class Bytes {
  buf = new Uint8Array(1 << 12);
  n = 0;
  push(x: number): void {
    if (this.n === this.buf.length) {
      const b = new Uint8Array(this.buf.length * 2);
      b.set(this.buf);
      this.buf = b;
    }
    this.buf[this.n++] = x & 0xff;
  }
  all(xs: ArrayLike<number>): void {
    for (let i = 0; i < xs.length; i++) this.push(xs[i]);
  }
  u16(v: number): void {
    this.push(v >> 8);
    this.push(v);
  }
  u32(v: number): void {
    this.push(v >>> 24);
    this.push(v >> 16);
    this.push(v >> 8);
    this.push(v);
  }
  ascii(s: string): void {
    for (let i = 0; i < 4; i++) this.push(s.charCodeAt(i) || 0x20);
  }
  vlq(v: number): void {
    v = Math.max(0, Math.round(v));
    const stack = [v & 0x7f];
    while ((v = Math.floor(v / 128)) > 0) stack.push((v & 0x7f) | 0x80);
    for (let i = stack.length - 1; i >= 0; i--) this.push(stack[i]);
  }
  view(): Uint8Array {
    return this.buf.subarray(0, this.n);
  }
}

/**
 * The bytes a text event stores. Text read from a file is Latin-1 (one byte per character) and goes back as it
 * came; text typed by a user with a character beyond Latin-1 ("Ü→", an emoji) is written as UTF-8.
 */
export function textBytes(s: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i));
  return out.some((c) => c > 255) ? Array.from(new TextEncoder().encode(s)) : out;
}

function metaBytes(e: EventData): [number, ArrayLike<number>] | null {
  if (e.type in TEXT_TYPES) return [TEXT_TYPES[e.type], textBytes((e as { text: string }).text ?? '')];
  switch (e.type) {
    case 'sequenceNumber': return [0x00, [(e.number >> 8) & 0xff, e.number & 0xff]];
    case 'channelPrefix': return [0x20, [e.channel & 0xff]];
    case 'portPrefix': return [0x21, [e.port & 0xff]];
    case 'endOfTrack': return null; // the writer adds its own, at the track's end
    case 'setTempo': {
      const t = Math.min(0xffffff, Math.max(1, Math.round(e.microsecondsPerBeat)));
      return [0x51, [t >> 16, (t >> 8) & 0xff, t & 0xff]];
    }
    case 'smpteOffset': return [0x54, [((SMPTE_BITS[e.frameRate] ?? 0) << 5) | (e.hour & 0x1f), e.min, e.sec, e.frame, e.subFrame]];
    case 'timeSignature': return [0x58, [e.numerator, Math.round(Math.log2(e.denominator)), e.metronome, e.thirtyseconds]];
    case 'keySignature': return [0x59, [e.key & 0xff, e.scale]];
    case 'sequencerSpecific': return [0x7f, e.data];
    case 'unknownMeta': return [e.metatypeByte, e.data];
    default: return null;
  }
}

/** Status byte and data bytes of a channel event, or null for meta/SysEx. */
function channelBytes(e: EventData): [number, number[]] | null {
  const d = (x: number) => x & 0x7f;
  switch (e.type) {
    case 'noteOn': return [0x90 | e.channel, [d(e.noteNumber), d(e.velocity)]];
    case 'noteOff': return [(e.byte9 && e.velocity === 0 ? 0x90 : 0x80) | e.channel, [d(e.noteNumber), d(e.velocity)]];
    case 'noteAftertouch': return [0xa0 | e.channel, [d(e.noteNumber), d(e.amount)]];
    case 'controller': return [0xb0 | e.channel, [d(e.controllerType), d(e.value)]];
    case 'programChange': return [0xc0 | e.channel, [d(e.programNumber)]];
    case 'channelAftertouch': return [0xd0 | e.channel, [d(e.amount)]];
    case 'pitchBend': {
      const v = Math.min(0x3fff, Math.max(0, e.value + 0x2000));
      return [0xe0 | e.channel, [v & 0x7f, v >> 7]];
    }
    default: return null;
  }
}

/** Events in tick order; equal ticks keep their order (a stable sort, skipped when already ordered). */
function ordered(events: TEvent[]): TEvent[] {
  for (let i = 1; i < events.length; i++)
    if (events[i].tick < events[i - 1].tick) return events.map((e, k) => ({ e, k })).sort((a, b) => a.e.tick - b.e.tick || a.k - b.k).map((x) => x.e);
  return events;
}

function writeTrack(out: Bytes, events: TEvent[], end: number): void {
  const body = new Bytes();
  let last = 0;
  let status = 0;
  for (const { tick, ev } of ordered(events)) {
    const sysex = ev.type === 'sysEx' || ev.type === 'endSysEx';
    const ch = sysex ? null : channelBytes(ev);
    const m = sysex || ch ? null : metaBytes(ev);
    if (!sysex && !ch && !m) continue;
    const t = Math.max(last, Math.round(tick));
    body.vlq(t - last);
    last = t;
    if (ch) {
      if (!(ev as { running?: true }).running || ch[0] !== status) body.push(ch[0]);
      status = ch[0];
      body.all(ch[1]);
      continue;
    }
    status = 0;
    if (m) {
      body.push(0xff);
      body.push(m[0]);
      body.vlq(m[1].length);
      body.all(m[1]);
    } else {
      const data = (ev as { data: ArrayLike<number> }).data;
      body.push(ev.type === 'sysEx' ? 0xf0 : 0xf7);
      body.vlq(data.length);
      body.all(data);
    }
  }
  body.vlq(Math.max(0, Math.round(end) - last));
  body.all([0xff, 0x2f, 0x00]);
  out.ascii('MTrk');
  out.u32(body.n);
  out.all(body.view());
}

/**
 * Writes the model as a Standard MIDI File: format, division, track order and every event as given, note-offs
 * written as note-on velocity 0 where they were read so, each end-of-track at max(track end, last event), and every
 * extra chunk in its place (one placed after more tracks than there are goes last).
 *
 * Running status is used exactly where an event carries `running` (`midi-file`'s flag, set by the reader), and only
 * after a channel event with the same status: after meta or SysEx the status byte is always written, as the standard
 * says. So a file comes back byte for byte whether or not it used running status (unless it ran status across meta
 * or SysEx, or encoded lengths and times longer than needed); new events without the flag get their own status.
 */
export function writeMidiFile(file: MidiFileModel): Uint8Array {
  const out = new Bytes();
  out.ascii('MThd');
  out.u32(6);
  out.u16(file.format);
  out.u16(file.tracks.length);
  const dv = file.division;
  out.u16('ppq' in dv ? dv.ppq & 0x7fff : ((256 - dv.fps) << 8) | (dv.ticksPerFrame & 0xff));
  const chunks = file.chunks.map((c, k) => ({ c, k })).sort((a, b) => a.c.afterTrack - b.c.afterTrack || a.k - b.k);
  let next = 0;
  const flush = (upTo: number) => {
    while (next < chunks.length && chunks[next].c.afterTrack <= upTo) {
      const { id, data } = chunks[next++].c;
      out.ascii(id);
      out.u32(data.length);
      out.all(data);
    }
  };
  file.tracks.forEach((track, i) => {
    flush(i);
    writeTrack(out, track.events, track.end);
  });
  flush(Infinity);
  return out.view().slice();
}
