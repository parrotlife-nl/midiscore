/**
 * Standard MIDI File writer for the Toolbox model. Our own instead of `midi-file`'s writer because that one copies
 * the whole track buffer for every multi-byte value (slow on big files) and cannot write the model's absolute ticks.
 */
import type { EventData, MidiFileModel, TEvent } from '../types';

const TEXT_TYPES: Record<string, number> = { text: 1, copyrightNotice: 2, trackName: 3, instrumentName: 4, lyrics: 5, marker: 6, cuePoint: 7 };
const SMPTE_BITS: Record<number, number> = { 24: 0, 25: 1, 29: 2, 30: 3 };

function vlq(out: number[], v: number): void {
  v = Math.max(0, Math.round(v));
  const stack = [v & 0x7f];
  while ((v = Math.floor(v / 128)) > 0) stack.push((v & 0x7f) | 0x80);
  for (let i = stack.length - 1; i >= 0; i--) out.push(stack[i]);
}

/** Text read from a file is Latin-1 (one byte per character); text typed by a user may need UTF-8. */
function textBytes(s: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i));
  return out.some((c) => c > 255) ? Array.from(new TextEncoder().encode(s)) : out;
}

function metaBytes(e: EventData): [number, number[]] | null {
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
    case 'sequencerSpecific': return [0x7f, Array.from(e.data)];
    case 'unknownMeta': return [e.metatypeByte, Array.from(e.data)];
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
  for (let i = 1; i < events.length; i++) if (events[i].tick < events[i - 1].tick) return events.map((e, k) => ({ e, k })).sort((a, b) => a.e.tick - b.e.tick || a.k - b.k).map((x) => x.e);
  return events;
}

/**
 * Writes the model as a Standard MIDI File: format, division, track order and every event as given, note-offs
 * written as note-on velocity 0 where they were read so, running status between channel events (reset after meta
 * and SysEx, as the standard says), and each end-of-track at max(track end, last event).
 */
export function writeMidi(file: MidiFileModel): Uint8Array {
  const out: number[] = [];
  const u16 = (v: number) => out.push((v >> 8) & 0xff, v & 0xff);
  const u32 = (v: number) => out.push((v >>> 24) & 0xff, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff);
  out.push(0x4d, 0x54, 0x68, 0x64);
  u32(6);
  u16(file.format);
  u16(file.tracks.length);
  const dv = file.division;
  u16('ppq' in dv ? dv.ppq & 0x7fff : ((256 - dv.fps) << 8) | (dv.ticksPerFrame & 0xff));
  for (const track of file.tracks) {
    const body: number[] = [];
    let last = 0;
    let status = 0;
    for (const { tick, ev } of ordered(track.events)) {
      const ch = channelBytes(ev);
      const m = ch ? null : ev.type === 'sysEx' || ev.type === 'endSysEx' ? null : metaBytes(ev);
      if (!ch && !m && ev.type !== 'sysEx' && ev.type !== 'endSysEx') continue;
      const t = Math.max(last, Math.round(tick));
      vlq(body, t - last);
      last = t;
      if (ch) {
        if (ch[0] !== status) body.push(ch[0]);
        status = ch[0];
        for (const x of ch[1]) body.push(x);
      } else if (m) {
        body.push(0xff, m[0] & 0xff);
        vlq(body, m[1].length);
        for (const x of m[1]) body.push(x & 0xff);
        status = 0;
      } else {
        const data = Array.from((ev as { data: ArrayLike<number> }).data);
        body.push(ev.type === 'sysEx' ? 0xf0 : 0xf7);
        vlq(body, data.length);
        for (const x of data) body.push(x & 0xff);
        status = 0;
      }
    }
    vlq(body, Math.max(0, Math.round(track.end) - last));
    body.push(0xff, 0x2f, 0x00);
    out.push(0x4d, 0x54, 0x72, 0x6b);
    u32(body.length);
    for (const x of body) out.push(x);
  }
  return Uint8Array.from(out);
}
