/** Score model → timed notes (ties merged), used by playback and "as notated" MIDI export. */
import { fracToTicks } from '../model/fraction';
import { barTicks, type ScoreModel } from '../model/score';
import { durTicks } from '../transcribe/beams';

export interface PlayNote {
  partId: string;
  channel: number;
  drum: boolean;
  pitch: number;
  vel: number;
  start: number; // ticks from score start
  end: number;
  /** ids of events (SVG elements) covered by this note */
  ids: string[];
}

export interface Performance {
  notes: PlayNote[];
  barStarts: number[];
  end: number;
  tempo: { at: number; bpm: number }[];
  /** event id → [start, end] ticks, for the cursor */
  spans: Map<string, [number, number]>;
}

export function perform(score: ScoreModel): Performance {
  const barStarts: number[] = [];
  let t = 0;
  for (const m of score.measures) {
    barStarts.push(t);
    t += barTicks(m.meter);
  }
  const end = t;
  const tempo: { at: number; bpm: number }[] = [];
  score.measures.forEach((m, i) => m.tempo !== undefined && tempo.push({ at: barStarts[i], bpm: m.tempo }));
  if (!tempo.length) tempo.push({ at: 0, bpm: 120 });
  const notes: PlayNote[] = [];
  const spans = new Map<string, [number, number]>();
  for (const part of score.parts) {
    const ch = part.channel ?? 0;
    for (const st of part.staves) {
      const open = new Map<number, PlayNote>(); // pitch → note waiting for tie end
      st.measures.forEach((m, mi) => {
        for (const v of m.voices) {
          for (const e of v.events) {
            const s = barStarts[mi] + fracToTicks(e.at);
            const len = e.kind === 'rest' && e.measureRest ? barTicks(score.measures[mi].meter) : durTicks(e);
            spans.set(e.id, [s, s + len]);
            if (e.kind !== 'note') continue;
            const stacc = e.marks.includes('staccato');
            for (const n of e.notes) {
              const prev = open.get(n.pitch);
              let pn: PlayNote;
              if (prev && prev.end === s) {
                prev.end = s + len;
                prev.ids.push(e.id);
                pn = prev;
              } else {
                const accent = e.marks.includes('accent');
                const vel = n.ghost ? Math.min(n.vel, 40) : accent ? Math.max(n.vel, 110) : n.vel;
                pn = { partId: part.id, channel: ch, drum: part.drum, pitch: n.pitch, vel, start: s, end: s + len, ids: [e.id] };
                notes.push(pn);
              }
              if (n.tieToNext && !part.drum) open.set(n.pitch, pn);
              else {
                open.delete(n.pitch);
                if (stacc && pn.ids.length === 1) pn.end = pn.start + Math.max(60, Math.round(len * 0.5));
                else if (!part.drum) pn.end = Math.max(pn.start + 30, pn.end - 10);
              }
            }
          }
        }
      });
    }
  }
  notes.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
  return { notes, barStarts, end, tempo, spans };
}

/** Tick → milliseconds with a tempo map. */
export function tickToMs(tick: number, tempo: { at: number; bpm: number }[]): number {
  let ms = 0;
  for (let i = 0; i < tempo.length; i++) {
    const a = tempo[i].at;
    const b = i + 1 < tempo.length ? tempo[i + 1].at : Infinity;
    if (tick <= a) break;
    const seg = Math.min(tick, b) - a;
    ms += (seg * 60000) / (tempo[i].bpm * 480);
  }
  return ms;
}

export function msToTick(ms: number, tempo: { at: number; bpm: number }[]): number {
  let acc = 0;
  for (let i = 0; i < tempo.length; i++) {
    const a = tempo[i].at;
    const b = i + 1 < tempo.length ? tempo[i + 1].at : Infinity;
    const segMs = ((b - a) * 60000) / (tempo[i].bpm * 480);
    if (ms <= acc + segMs) return a + ((ms - acc) * tempo[i].bpm * 480) / 60000;
    acc += segMs;
  }
  return 0;
}
