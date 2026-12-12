/**
 * A Standard MIDI File as the stream a sequencer playing it would send. Parsed here rather than with core's
 * importMidiFile because each track's port (meta event 0x21) decides its voice (Core spec §4.1, fixture convention).
 */
import { PULSES_PER_QUARTER, readMidiFile } from '@miditools/core';
import type { EngineInput } from './types';

export interface FileStreamOptions {
  clock: boolean;
  port?: string;
  startMs?: number;
  /** What core's reader had to skip in a damaged file, in plain words; the rest is still analysed. */
  onSkipped?: (skipped: string[]) => void;
}

interface Timed extends EngineInput {
  tick: number;
  /** Sort rank at equal times: transport first, then clock, note-offs, everything else; Stop last. */
  rank: number;
  order: number;
}

export function fileToInputs(data: Uint8Array, options: FileStreamOptions): EngineInput[] {
  const { file, skipped } = readMidiFile(data);
  if (!('ppq' in file.division)) throw new Error('SMPTE-timed MIDI files are not supported; save it with ticks per quarter note');
  // Notes from core's reader, about damage or about what it repaired (a missing end marker); shown after the refusal check.
  if (skipped.length) options.onSkipped?.(skipped);
  const ppq = file.division.ppq;
  const defaultPort = options.port ?? 'file';
  const start = options.startMs ?? 0;
  const tempos: { tick: number; usPerBeat: number }[] = [];
  const out: Timed[] = [];
  let order = 0;
  let endTick = 0;
  const add = (tick: number, port: string, bytes: number[], rank: number) => out.push({ tick, port, bytes, rank, order: order++, t: 0 });
  for (const track of file.tracks) {
    let port = defaultPort;
    for (const { tick, ev } of track.events) {
      switch (ev.type) {
        case 'portPrefix':
          port = `port${ev.port}`;
          break;
        case 'setTempo':
          tempos.push({ tick, usPerBeat: ev.microsecondsPerBeat });
          break;
        case 'noteOn':
          add(tick, port, [0x90 | ev.channel, ev.noteNumber, ev.velocity], ev.velocity === 0 ? 2 : 3);
          break;
        case 'noteOff':
          add(tick, port, [0x80 | ev.channel, ev.noteNumber, ev.velocity], 2);
          break;
        case 'controller':
          add(tick, port, [0xb0 | ev.channel, ev.controllerType, ev.value], 3);
          break;
        case 'programChange':
          add(tick, port, [0xc0 | ev.channel, ev.programNumber], 3);
          break;
        case 'channelAftertouch':
          add(tick, port, [0xd0 | ev.channel, ev.amount], 3);
          break;
        case 'noteAftertouch':
          add(tick, port, [0xa0 | ev.channel, ev.noteNumber, ev.amount], 3);
          break;
        case 'pitchBend': {
          const v = ev.value + 8192;
          add(tick, port, [0xe0 | ev.channel, v & 0x7f, (v >> 7) & 0x7f], 3);
          break;
        }
        case 'sysEx':
          add(tick, port, [0xf0, ...Array.from(ev.data)], 3);
          break;
        default:
          break;
      }
    }
    endTick = Math.max(endTick, track.end);
  }
  tempos.sort((a, b) => a.tick - b.tick);
  if (!tempos.length || tempos[0].tick > 0) tempos.unshift({ tick: 0, usPerBeat: 500000 });
  // ms at the start of each tempo segment, so each tick converts in one lookup.
  const segMs: number[] = [0];
  for (let i = 1; i < tempos.length; i++) segMs.push(segMs[i - 1] + ((tempos[i].tick - tempos[i - 1].tick) * tempos[i - 1].usPerBeat) / ppq / 1000);
  let seg = 0;
  const msOf = (tick: number) => {
    if (seg > 0 && tempos[seg].tick > tick) seg = 0;
    while (seg + 1 < tempos.length && tempos[seg + 1].tick <= tick) seg++;
    return start + segMs[seg] + ((tick - tempos[seg].tick) * tempos[seg].usPerBeat) / ppq / 1000;
  };
  add(0, defaultPort, [0xfa], 0);
  if (options.clock) {
    const step = ppq / PULSES_PER_QUARTER;
    for (let i = 0; i * step <= endTick + 1e-9; i++) add(i * step, defaultPort, [0xf8], 1);
  }
  add(endTick, defaultPort, [0xfc], 4);
  out.sort((a, b) => a.tick - b.tick || a.rank - b.rank || a.order - b.order);
  return out.map((e) => ({ port: e.port, t: msOf(e.tick), bytes: e.bytes }));
}
