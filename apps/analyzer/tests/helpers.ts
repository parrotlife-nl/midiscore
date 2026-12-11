/** Test helpers: stream a MIDI file through the live path (fileToInputs → push → snapshot) like the worker does. */
import { AnalysisEngine, fileToInputs, type EngineInput, type EngineOptions, type Snapshot, type VoiceTiming } from '../src/engine';

export const ROOT = decodeURIComponent(new URL('../../..', import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1').replace(/\/$/, '');

/** Input chunk length: the page forwards MIDI to the worker in small batches. */
const CHUNK_MS = 50;

export interface StreamResult {
  events: EngineInput[];
  final: Snapshot;
  /** Snapshots taken just before the given times. */
  marks: Snapshot[];
  engine: AnalysisEngine;
}

/** Push the events chunk by chunk, taking a snapshot after each (10–20 a second) and at each mark. */
export function stream(events: EngineInput[], options: Partial<EngineOptions> = {}, marks: number[] = []): StreamResult {
  const engine = new AnalysisEngine(options);
  const pending = [...marks].sort((a, b) => a - b);
  const taken: Snapshot[] = [];
  let i = 0;
  const end = events.length ? events[events.length - 1].t : 0;
  for (let t = events.length ? events[0].t : 0; i < events.length; t += CHUNK_MS) {
    while (pending.length && pending[0] <= t) {
      const m = pending.shift()!;
      const chunk: EngineInput[] = [];
      while (i < events.length && events[i].t <= m) chunk.push(events[i++]);
      engine.push(chunk);
      taken.push(engine.snapshot(m));
    }
    const chunk: EngineInput[] = [];
    while (i < events.length && events[i].t <= t) chunk.push(events[i++]);
    engine.push(chunk);
    engine.snapshot(Math.min(t, end));
  }
  return { events, final: engine.snapshot(end), marks: taken, engine };
}

export function streamFile(bytes: Uint8Array, clock: boolean, options: Partial<EngineOptions> = {}, marks: number[] = []): StreamResult {
  return stream(fileToInputs(bytes, { clock, port: 'file' }), options, marks);
}

/** Time of beat n (0-based) from the clock pulses in a stream (24 per beat). */
export function beatTime(events: EngineInput[], beat: number): number {
  const pulses = events.filter((e) => e.bytes[0] === 0xf8).map((e) => e.t);
  const i = Math.round(beat * 24);
  const last = pulses.length - 1;
  // Past the file's end (it stops at the last note-off): continue at the last interval.
  return i <= last ? pulses[i] : pulses[last] + (i - last) * (pulses[last] - pulses[last - 1]);
}

/**
 * The timing row for a fixture voice key: `device:part` on a melodic channel, `device:instrument` on channel 10
 * (one row per drum instrument), with `portN:` in front when the case uses several ports.
 */
export function voiceRow(snap: Snapshot, key: string, spec: { channel: number; port?: number }): VoiceTiming | undefined {
  const port = spec.port !== undefined ? `port${spec.port}:` : null;
  const onPort = (r: VoiceTiming) => !port || r.voice.startsWith(port);
  if (spec.channel === 10) {
    const name = key.split(':').pop();
    return snap.timing.drumNotes?.find((r) => r.name === name && r.voice.endsWith(':10') && onPort(r));
  }
  return snap.timing.voices.find((r) => r.voice.endsWith(`:${spec.channel}`) && onPort(r));
}
