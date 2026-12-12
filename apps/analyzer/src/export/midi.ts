/**
 * The session as a Standard MIDI File (proposal §12): type 1, a conductor track with tempo, meter and markers, then
 * one track per input port holding that port's messages as they came in.
 *
 * One track per port rather than per port:channel: a port's SysEx and controller messages keep their order with its
 * notes, and the Analyzer's own file reader gives each track's port prefix (meta 0x21) its own voices again, so
 * reopening the file brings back the same voices. MIDI clock and other real-time bytes have no place in a file; the
 * tempo stands in for them.
 */
import { type EventData, type MidiFileModel, type TEvent } from '@miditools/core';
import type { EngineInput, Grid, Meter } from '../engine';

/**
 * Ticks per quarter note. 1920 keeps a tick under 0.5 ms down to 62 BPM (and under 1 ms down to 31 BPM), so live
 * timing survives the trip to ticks, and it is a resolution common sequencers read.
 */
export const PPQ = 1920;

export interface SessionTiming {
  /** The analysis grid: tick 0 goes on one of its bar lines so a sequencer shows the same bars. */
  grid: Grid | null;
  meter: Meter | null;
  /** Detected tempo, used when there is no grid. */
  bpm: number | null;
}

export interface SessionMidiOptions {
  title: string;
  timing: SessionTiming;
  portName(port: string): string;
  markers?: { t: number; text: string }[];
  /** Time of tick 0; by default the grid's last bar line at or before the first message. */
  startMs?: number;
}

/** Tick 0's time and the tempo the file states, which every tick conversion uses. */
export function timeline(events: EngineInput[], timing: SessionTiming, startMs?: number): { t0: number; usPerQuarter: number } {
  const { grid, meter, bpm } = timing;
  const quarterMs = grid ? (grid.beatMs * (meter?.unit ?? 4)) / 4 : 60000 / (bpm && bpm > 0 ? bpm : 120);
  // Ticks are converted with the tempo as written (whole µs), so reading the file back gives the same times.
  const usPerQuarter = Math.round(quarterMs * 1000);
  const first = events.length ? events[0].t : 0;
  let t0 = startMs ?? first;
  if (startMs === undefined && grid) {
    const barMs = grid.beatsPerBar * grid.beatMs;
    // A first message a float hair after a bar line belongs to that bar, not the one before.
    t0 = grid.originMs - Math.ceil((grid.originMs - first) / barMs - 1e-6) * barMs;
  }
  return { t0, usPerQuarter };
}

/** One incoming message as a file event; null for what a file cannot hold (clock, transport and other real-time). */
export function fileEvent(bytes: number[]): EventData | null {
  const [s, a = 0, b = 0] = bytes;
  const channel = s & 15;
  switch (s & 0xf0) {
    case 0x80: return { type: 'noteOff', channel, noteNumber: a, velocity: b };
    case 0x90: return { type: 'noteOn', channel, noteNumber: a, velocity: b };
    case 0xa0: return { type: 'noteAftertouch', channel, noteNumber: a, amount: b };
    case 0xb0: return { type: 'controller', channel, controllerType: a, value: b };
    case 0xc0: return { type: 'programChange', channel, programNumber: a };
    case 0xd0: return { type: 'channelAftertouch', channel, amount: a };
    case 0xe0: return { type: 'pitchBend', channel, value: ((b << 7) | a) - 0x2000 };
    default: return s === 0xf0 ? { type: 'sysEx', data: bytes.slice(1) } : null;
  }
}

export function sessionModel(events: EngineInput[], opts: SessionMidiOptions): MidiFileModel {
  const { t0, usPerQuarter } = timeline(events, opts.timing, opts.startMs);
  const tick = (t: number) => Math.max(0, Math.round(((t - t0) * 1000 * PPQ) / usPerQuarter));
  const meter = opts.timing.meter;
  const conductor: TEvent[] = [
    { tick: 0, ev: { type: 'trackName', text: opts.title } },
    { tick: 0, ev: { type: 'setTempo', microsecondsPerBeat: usPerQuarter } },
  ];
  if (meter) conductor.push({ tick: 0, ev: { type: 'timeSignature', numerator: meter.count, denominator: meter.unit, metronome: 24, thirtyseconds: 8 } });
  for (const m of opts.markers ?? []) conductor.push({ tick: tick(m.t), ev: { type: 'marker', text: m.text } });

  const ports: string[] = [];
  const byPort = new Map<string, TEvent[]>();
  for (const e of events) {
    const ev = fileEvent(e.bytes);
    if (!ev) continue;
    let list = byPort.get(e.port);
    if (!list) {
      ports.push(e.port);
      byPort.set(e.port, (list = []));
    }
    list.push({ tick: tick(e.t), ev });
  }
  // A port prefix only with several ports: on a single-port file it would rename that port when the file is reopened.
  const tracks = ports.map((port, i) => {
    const head: TEvent[] = [{ tick: 0, ev: { type: 'trackName', text: opts.portName(port) } }];
    if (ports.length > 1) head.push({ tick: 0, ev: { type: 'portPrefix', port: i } });
    const body = byPort.get(port)!;
    return { events: [...head, ...body], end: body.length ? body[body.length - 1].tick : 0 };
  });
  const end = Math.max(0, ...tracks.map((t) => t.end), ...conductor.map((e) => e.tick));
  return { format: 1, division: { ppq: PPQ }, tracks: [{ events: conductor, end }, ...tracks], chunks: [] };
}


/** Controllers whose value sets how the range sounds from its first tick: bank, volume, pan, expression, sustain. */
const CARRIED_CC = [0, 32, 7, 10, 11, 64];
const BEND_CENTRE = [0, 0x40];

/** The setup of one port and channel: last program, carried controllers and pitch bend. */
interface ChannelState {
  port: string;
  ch: number;
  program?: number;
  cc: Map<number, number>;
  bend?: number[];
}

/**
 * The messages between two moments, for a marker range put on the shelf. Notes crossing an edge are clipped, not
 * dropped: a note already sounding at `startMs` starts there (same velocity), and one still sounding at `endMs` ends
 * there. The channel setup in force at the start (program, bank, volume, pan, expression, sustain, bend) comes first,
 * so the range sounds as it did in the session; at the end, sustain and bend left on are released.
 */
export function rangeEvents(events: EngineInput[], startMs: number, endMs: number): EngineInput[] {
  const sounding = new Map<string, EngineInput>();
  const channels = new Map<string, ChannelState>();
  const out: EngineInput[] = [];
  let started = false;
  const start = () => {
    started = true;
    for (const c of channels.values()) {
      const at = (bytes: number[]) => out.push({ port: c.port, t: startMs, bytes });
      // Bank select before the program change it applies to.
      for (const n of [0, 32]) if (c.cc.has(n)) at([0xb0 | c.ch, n, c.cc.get(n)!]);
      if (c.program !== undefined) at([0xc0 | c.ch, c.program]);
      for (const n of [7, 10, 11, 64]) if (c.cc.has(n)) at([0xb0 | c.ch, n, c.cc.get(n)!]);
      if (c.bend) at([0xe0 | c.ch, ...c.bend]);
    }
    for (const e of sounding.values()) out.push({ port: e.port, t: startMs, bytes: [...e.bytes] });
  };
  for (const e of events) {
    if (e.t >= endMs) break;
    if (!started && e.t >= startMs) start();
    const [st, a = 0, b = 0] = e.bytes;
    const s = st & 0xf0;
    if (s >= 0x80 && s <= 0xe0) {
      const ck = `${e.port}\u0000${st & 15}`;
      let c = channels.get(ck);
      if (!c) channels.set(ck, (c = { port: e.port, ch: st & 15, cc: new Map() }));
      if (s === 0xc0) c.program = a;
      else if (s === 0xb0 && CARRIED_CC.includes(a)) c.cc.set(a, b);
      else if (s === 0xe0) c.bend = [a, b];
      else if (s === 0x80 || s === 0x90) {
        const k = `${ck}\u0000${a}`;
        if (s === 0x90 && b > 0) sounding.set(k, e);
        else sounding.delete(k);
      }
    }
    if (started) out.push(e);
  }
  if (!started) start();
  for (const e of sounding.values()) out.push({ port: e.port, t: endMs, bytes: [0x80 | (e.bytes[0] & 15), e.bytes[1], 0] });
  for (const c of channels.values()) {
    if ((c.cc.get(64) ?? 0) >= 64) out.push({ port: c.port, t: endMs, bytes: [0xb0 | c.ch, 64, 0] });
    if (c.bend && (c.bend[0] !== BEND_CENTRE[0] || c.bend[1] !== BEND_CENTRE[1])) out.push({ port: c.port, t: endMs, bytes: [0xe0 | c.ch, ...BEND_CENTRE] });
  }
  return out;
}
