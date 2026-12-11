/** Tempo maths on the shared tick grid (PPQ per quarter note, as in timelines and the score model). */
import { PPQ } from '../model/fraction';

/** Tempo changes in tick order: from tick `at` on, `bpm` quarter notes per minute. The first entry is at tick 0. */
export type TempoMap = { at: number; bpm: number }[];

/** Milliseconds from tick 0 to `tick`. */
export function tickToMs(tick: number, tempo: TempoMap): number {
  let ms = 0;
  for (let i = 0; i < tempo.length; i++) {
    const a = tempo[i].at;
    const b = i + 1 < tempo.length ? tempo[i + 1].at : Infinity;
    if (tick <= a) break;
    const seg = Math.min(tick, b) - a;
    ms += (seg * 60000) / (tempo[i].bpm * PPQ);
  }
  return ms;
}

/** The tick reached `ms` after tick 0 (the inverse of tickToMs). */
export function msToTick(ms: number, tempo: TempoMap): number {
  let acc = 0;
  for (let i = 0; i < tempo.length; i++) {
    const a = tempo[i].at;
    const b = i + 1 < tempo.length ? tempo[i + 1].at : Infinity;
    const segMs = ((b - a) * 60000) / (tempo[i].bpm * PPQ);
    if (ms <= acc + segMs) return a + ((ms - acc) * tempo[i].bpm * PPQ) / 60000;
    acc += segMs;
  }
  return 0;
}
