/** Score model → timed notes (ties merged), used by playback and "as notated" MIDI export. */
import { barTicks, beatsOf, fracToTicks } from '@miditools/core';
import type { Event, Note, ScoreModel } from '../model/score';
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
  /** Metronome clicks: every beat, accent on the first of each bar. */
  clicks: { at: number; accent: boolean }[];
}

/** How long each grace note sounds (ticks at 480 per quarter: a 32nd). */
export const GRACE_PLAY_TICKS = 60;

/**
 * Grace notes take no time in the bar, so they are played just before their main note: each sounds for a 32nd and
 * the group ends where the main note starts, cutting the note before it short. At the very start of the score there
 * is no time before, so the group plays on the beat and the main note starts after it.
 */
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
  /** Trilled notes and their upper pitch; expanded once their tie chain is complete. */
  const trilled = new Map<PlayNote, number>();
  const fifthsAt: number[] = [];
  score.measures.forEach((m, i) => fifthsAt.push(m.key?.fifths ?? fifthsAt[i - 1] ?? 0));
  const spans = new Map<string, [number, number]>();
  for (const part of score.parts) {
    const ch = part.channel ?? 0;
    for (const st of part.staves) {
      // Per voice: pitch → note waiting for its tie end (a tie never joins notes of two voices), the voice's notes
      // (a grace group cuts only the note before it in its own voice) and graces waiting for their main note.
      const open: Map<number, PlayNote>[] = [];
      const voiceNotes: PlayNote[][] = [];
      const pending: Event[][] = [];
      st.measures.forEach((m, mi) => {
        m.voices.forEach((v, vi) => {
          const waiting = (open[vi] ??= new Map());
          const played = (voiceNotes[vi] ??= []);
          const graces = (pending[vi] ??= []);
          for (const e of v.events) {
            if (e.grace) {
              graces.push(e);
              continue;
            }
            const s = barStarts[mi] + fracToTicks(e.at);
            let delay = 0;
            if (graces.length) {
              const before = s >= graces.length * GRACE_PLAY_TICKS;
              const first = before ? s - graces.length * GRACE_PLAY_TICKS : s;
              for (const pn of played) if (pn.start < first && pn.end > first) pn.end = Math.max(pn.start + 30, first);
              graces.forEach((g, gi) => {
                const gs = first + gi * GRACE_PLAY_TICKS;
                spans.set(g.id, [gs, gs + GRACE_PLAY_TICKS]);
                if (g.kind !== 'note') return;
                for (const n of g.notes) {
                  const pn = { partId: part.id, channel: ch, drum: part.drum, pitch: n.pitch, vel: n.vel, start: gs, end: gs + GRACE_PLAY_TICKS, ids: [g.id] };
                  notes.push(pn);
                  played.push(pn);
                }
              });
              if (!before) delay = graces.length * GRACE_PLAY_TICKS;
              graces.length = 0;
            }
            const len = e.kind === 'rest' && e.measureRest ? barTicks(score.measures[mi].meter) : durTicks(e);
            spans.set(e.id, [s, s + len]);
            if (e.kind !== 'note') continue;
            const stacc = e.marks.includes('staccato');
            for (const n of e.notes) {
              const prev = waiting.get(n.pitch);
              let pn: PlayNote;
              if (prev && prev.end === s) {
                prev.end = s + len;
                prev.ids.push(e.id);
                pn = prev;
              } else {
                const accent = e.marks.includes('accent');
                const vel = n.ghost ? Math.min(n.vel, 40) : accent ? Math.max(n.vel, 110) : n.vel;
                pn = { partId: part.id, channel: ch, drum: part.drum, pitch: n.pitch, vel, start: s + delay, end: Math.max(s + delay + 30, s + len), ids: [e.id] };
                notes.push(pn);
                played.push(pn);
                if (e.marks.includes('trill') && !part.drum) trilled.set(pn, upperNeighbour(n, fifthsAt[mi]));
              }
              if (n.tieToNext && !part.drum) waiting.set(n.pitch, pn);
              else {
                waiting.delete(n.pitch);
                if (stacc && pn.ids.length === 1) pn.end = pn.start + Math.max(60, Math.round(len * 0.5));
                else if (!part.drum) pn.end = Math.max(pn.start + 30, pn.end - 10);
              }
            }
          }
        });
      });
    }
  }
  for (const [pn, upper] of trilled) notes.splice(notes.indexOf(pn), 1, ...trillNotes(pn, upper));
  notes.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
  const clicks: { at: number; accent: boolean }[] = [];
  score.measures.forEach((m, mi) => {
    const { beats, len } = beatsOf(m.meter);
    for (let b = 0; b < beats; b++) clicks.push({ at: barStarts[mi] + b * len, accent: b === 0 });
  });
  return { notes, barStarts, end, tempo, spans, clicks };
}

const NATURAL = [0, 2, 4, 5, 7, 9, 11];
const STEPS = 'CDEFGAB';
/** Sharps are added in this order, flats in reverse. */
const FIFTHS_ORDER = 'FCGDAEB';

/** Upper neighbour on the next letter, with the key signature's accidental (the written note's own one is ignored). */
export function upperNeighbour(n: Note, fifths: number): number {
  const i = STEPS.indexOf(n.spelling.step);
  const step = STEPS[(i + 1) % 7];
  const octave = n.spelling.octave + (i === 6 ? 1 : 0);
  const pos = FIFTHS_ORDER.indexOf(step);
  const alter = fifths > 0 && pos < fifths ? 1 : fifths < 0 && 6 - pos < -fifths ? -1 : 0;
  const upper = 12 * (octave + 1) + NATURAL[(i + 1) % 7] + alter;
  // A chromatically raised note (E# in C) can reach its neighbour's pitch; a trill always moves up.
  return upper > n.pitch ? upper : n.pitch + 1;
}

/** As notated, a trill is 32nds alternating main and upper note from the main note, over the note's length. */
const TRILL_STEP = 60;
function trillNotes(pn: PlayNote, upper: number): PlayNote[] {
  const out: PlayNote[] = [];
  for (let t = pn.start, k = 0; t < pn.end; t += TRILL_STEP, k++) {
    out.push({ ...pn, ids: pn.ids, pitch: k % 2 ? upper : pn.pitch, start: t, end: Math.min(pn.end, t + TRILL_STEP - 5) });
  }
  return out;
}
