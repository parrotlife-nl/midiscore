/** Beams (proposal §6.6): consecutive flagged notes inside the same beat are beamed. */
import { beatTicks, fracToTicks } from '@miditools/core';
import type { Event, ScoreModel } from '../model/score';

/** Time an event takes in its bar; a grace note takes none. */
export function durTicks(e: Event): number {
  if ((e.kind === 'rest' && e.measureRest) || e.grace) return 0;
  let t = 1920 / e.dur.base;
  let add = t / 2;
  for (let i = 0; i < e.dur.dots; i++) {
    t += add;
    add /= 2;
  }
  if (e.dur.tuplet) t = (t * e.dur.tuplet.normal) / e.dur.tuplet.actual;
  return Math.round(t);
}

export function assignBeams(score: ScoreModel): void {
  for (const part of score.parts) {
    for (const st of part.staves) {
      st.measures.forEach((m, bi) => {
        const B = beatTicks(score.measures[bi]?.meter ?? { count: 4, unit: 4 });
        m.voices.forEach((v, vi) => beamVoice(v.events, B, `${st.id}b${bi}${vi ? 'v2' : ''}`));
      });
    }
  }
}

export function beamVoice(events: Event[], beat: number, prefix: string): void {
  for (const e of events) delete e.beam;
  let group: Event[] = [];
  let groupBeat = -1;
  let n = 0;
  const flush = () => {
    if (group.length >= 2) {
      const id = `${prefix}g${n++}`;
      for (const e of group) e.beam = id;
    }
    group = [];
  };
  for (const e of events) {
    // A grace note neither joins nor breaks the beam of the notes around it.
    if (e.grace) continue;
    const start = fracToTicks(e.at);
    const end = start + durTicks(e);
    const flagged = e.kind === 'note' && e.dur.base >= 8;
    const b = Math.floor(start / beat);
    const sameBeat = Math.floor((end - 1) / beat) === b;
    if (!flagged || !sameBeat) {
      flush();
      groupBeat = -1;
      continue;
    }
    if (b !== groupBeat) {
      flush();
      groupBeat = b;
    }
    group.push(e);
  }
  flush();
}
