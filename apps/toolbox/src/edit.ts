/**
 * Hand edits (proposal §10): a history step `{ op: 'edit', edits: [...] }` that belongs to one file. Notes and
 * events are addressed by [track, event index] in the file the step applies to (the result of the steps before
 * it), so the step replays the same way as long as those steps do. Pure, like the operations.
 */
import { pairNotes, trackEnd, type Note } from './notes';
import { runStep } from './ops';
import { Editor, plural } from './ops/util';
import type { EventData, MidiFileModel, NamedFile, OpContext, OpResult, Step } from './types';

/** [track index, event index] of a note-on or another event. */
export type Ref = [track: number, index: number];

export type Edit =
  /** Move a note by ticks and semitones. */
  | { t: 'move'; n: Ref; dt: number; dp: number }
  /** Set a note's end tick. */
  | { t: 'resize'; n: Ref; end: number }
  | { t: 'vel'; n: Ref; vel: number }
  | { t: 'del'; n: Ref }
  /** `ch` is the MIDI channel 0–15. */
  | { t: 'add'; track: number; ch: number; pitch: number; vel: number; start: number; end: number }
  /** Change the value of a non-note event: number for channel events and tempo (BPM), text for text events, "n/d" for a meter. */
  | { t: 'value'; e: Ref; value: number | string }
  | { t: 'delEvent'; e: Ref };

export const EDIT_OP = 'edit';

export interface EditStep extends Step {
  op: 'edit';
  edits: Edit[];
  /** Which output of the previous steps the edits belong to; 0 when missing. */
  file?: number;
}

export const isEditStep = (s: Step): s is EditStep => s.op === EDIT_OP;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(v)));
const key = ([t, i]: Ref) => `${t}:${i}`;

const TEXT_TYPES = new Set(['text', 'copyrightNotice', 'trackName', 'instrumentName', 'lyrics', 'marker', 'cuePoint']);

/** The editable value of an event, or undefined for events whose value is not edited by hand (SysEx, unknown meta). */
export function eventValue(e: EventData): number | string | undefined {
  switch (e.type) {
    case 'controller':
      return e.value;
    case 'pitchBend':
      return e.value;
    case 'programChange':
      return e.programNumber + 1; // musicians count programs 1–128
    case 'channelAftertouch':
    case 'noteAftertouch':
      return e.amount;
    case 'setTempo':
      return Math.round((60e6 / e.microsecondsPerBeat) * 100) / 100;
    case 'timeSignature':
      return `${e.numerator}/${e.denominator}`;
    default:
      return TEXT_TYPES.has(e.type) ? (e as { text: string }).text : undefined;
  }
}

/** The event with a new value; throws with a musician-readable message on a value out of range. */
function withValue(e: EventData, value: number | string): EventData {
  const n = Number(value);
  const need = (ok: boolean, what: string) => {
    if (!ok) throw new Error(what);
  };
  switch (e.type) {
    case 'controller':
      need(Number.isFinite(n) && n >= 0 && n <= 127, 'A controller value is 0–127.');
      return { ...e, value: clamp(n, 0, 127) };
    case 'pitchBend':
      need(Number.isFinite(n) && n >= -8192 && n <= 8191, 'Pitch bend is −8192 to 8191.');
      return { ...e, value: clamp(n, -8192, 8191) };
    case 'programChange':
      need(Number.isFinite(n) && n >= 1 && n <= 128, 'A program is 1–128.');
      return { ...e, programNumber: clamp(n, 1, 128) - 1 };
    case 'channelAftertouch':
    case 'noteAftertouch':
      need(Number.isFinite(n) && n >= 0 && n <= 127, 'Aftertouch is 0–127.');
      return { ...e, amount: clamp(n, 0, 127) };
    case 'setTempo':
      need(Number.isFinite(n) && n >= 10 && n <= 999, 'A tempo is 10–999 BPM.');
      return { ...e, microsecondsPerBeat: Math.round(60e6 / n) };
    case 'timeSignature': {
      const m = /^\s*(\d+)\s*\/\s*(\d+)\s*$/.exec(String(value));
      const num = m ? Number(m[1]) : 0;
      const den = m ? Number(m[2]) : 0;
      need(num >= 1 && num <= 32 && [1, 2, 4, 8, 16, 32].includes(den), 'A meter looks like 4/4 or 6/8.');
      return { ...e, numerator: num, denominator: den };
    }
    default:
      if (TEXT_TYPES.has(e.type)) return { ...e, text: String(value) } as EventData;
      throw new Error('This event has no value to edit.');
  }
}

interface NoteState {
  n: Note;
  start: number;
  end: number;
  pitch: number;
  vel: number;
  del: boolean;
}

/**
 * Applies hand edits to a file. Several edits may address one note; they apply in order. Edits whose address no
 * longer points at a note or event (because a step before them changed) are skipped with a warning.
 */
export function applyEdits(file: MidiFileModel, edits: Edit[]): { file: MidiFileModel; changed: number; summary: string; warnings: string[] } {
  const notes = new Map<string, Note>();
  for (const n of pairNotes(file)) notes.set(key(n.on), n);
  const states = new Map<string, NoteState>();
  const evEdits = new Map<string, { value?: number | string; del?: boolean }>();
  const adds: Extract<Edit, { t: 'add' }>[] = [];
  let lost = 0;
  const bad: string[] = [];
  const counts = { moved: 0, resized: 0, vel: 0, del: 0, add: 0, value: 0, delEvent: 0 };

  const state = (r: Ref): NoteState | undefined => {
    const k = key(r);
    let s = states.get(k);
    if (!s) {
      const n = notes.get(k);
      if (!n) return undefined;
      s = { n, start: n.start, end: n.end, pitch: n.pitch, vel: n.vel, del: false };
      states.set(k, s);
    }
    return s;
  };

  for (const e of edits) {
    if (e.t === 'add') {
      adds.push(e);
      continue;
    }
    if (e.t === 'value' || e.t === 'delEvent') {
      const ev = file.tracks[e.e[0]]?.events[e.e[1]];
      if (!ev || ev.ev.type === 'noteOff' || ev.ev.type === 'noteOn') {
        lost++;
        continue;
      }
      const cur = evEdits.get(key(e.e)) ?? {};
      if (e.t === 'delEvent') cur.del = true;
      else cur.value = e.value;
      evEdits.set(key(e.e), cur);
      continue;
    }
    const s = state(e.n);
    if (!s || s.del) {
      lost++;
      continue;
    }
    if (e.t === 'move') {
      const len = s.end - s.start;
      s.start = Math.max(0, Math.round(s.start + e.dt));
      s.end = s.start + len;
      s.pitch = clamp(s.pitch + e.dp, 0, 127);
    } else if (e.t === 'resize') s.end = Math.max(s.start + 1, Math.round(e.end));
    else if (e.t === 'vel') s.vel = clamp(e.vel, 1, 127);
    else s.del = true;
  }

  const ed = new Editor(file);
  for (const s of states.values()) {
    const { n } = s;
    const timed = s.start !== n.start || s.end !== n.end;
    if (s.del) {
      ed.remove(n.on);
      if (n.off) ed.remove(n.off);
      counts.del++;
      continue;
    }
    if (s.start !== n.start || s.pitch !== n.pitch) counts.moved++;
    if (s.end - s.start !== n.end - n.start) counts.resized++;
    if (s.vel !== n.vel) counts.vel++;
    const on = ed.at(n.on);
    on.ev = { type: 'noteOn', channel: n.ch, noteNumber: s.pitch, velocity: s.vel };
    if (s.start !== n.start) ed.setTick(n.on, s.start);
    if (n.off) {
      const off = ed.at(n.off);
      off.ev = { ...(off.ev as Extract<EventData, { type: 'noteOff' }>), noteNumber: s.pitch };
      if (s.end !== n.end) ed.setTick(n.off, s.end);
    } else if (timed || s.end !== n.end) {
      // A note that never ended gets a note-off once it is moved or given a length.
      ed.insert(n.track, { tick: s.end, ev: { type: 'noteOff', channel: n.ch, noteNumber: s.pitch, velocity: 0 } });
    }
    const t = ed.file.tracks[n.track];
    t.end = Math.max(t.end, s.end);
  }
  for (const a of adds) {
    const t = ed.file.tracks[a.track];
    if (!t) {
      lost++;
      continue;
    }
    const start = Math.max(0, Math.round(a.start));
    const end = Math.max(start + 1, Math.round(a.end));
    const ch = clamp(a.ch, 0, 15);
    const pitch = clamp(a.pitch, 0, 127);
    ed.insert(a.track, { tick: start, ev: { type: 'noteOn', channel: ch, noteNumber: pitch, velocity: clamp(a.vel, 1, 127) } });
    ed.insert(a.track, { tick: end, ev: { type: 'noteOff', channel: ch, noteNumber: pitch, velocity: 0 } });
    t.end = Math.max(trackEnd(t), end);
    counts.add++;
  }
  for (const [k, v] of evEdits) {
    const r = k.split(':').map(Number) as Ref;
    if (v.del) {
      ed.remove(r);
      counts.delEvent++;
      continue;
    }
    const e = ed.at(r);
    try {
      e.ev = withValue(e.ev, v.value!);
      counts.value++;
    } catch (err) {
      bad.push((err as Error).message);
    }
  }
  const out = ed.done();
  const parts = [
    counts.moved && `${plural(counts.moved, 'note')} moved`,
    counts.resized && `${plural(counts.resized, 'note')} resized`,
    counts.vel && `${plural(counts.vel, 'velocity', 'velocities')} changed`,
    counts.add && `${plural(counts.add, 'note')} added`,
    counts.del && `${plural(counts.del, 'note')} deleted`,
    counts.value && `${plural(counts.value, 'event')} changed`,
    counts.delEvent && `${plural(counts.delEvent, 'event')} deleted`,
  ].filter(Boolean);
  const changed = Object.values(counts).reduce((a, b) => a + b, 0);
  const warnings = [...bad];
  if (lost) warnings.push(`${plural(lost, 'hand edit')} no longer match a note or event (a step before ${lost === 1 ? 'it' : 'them'} changed) and ${lost === 1 ? 'was' : 'were'} skipped.`);
  return { file: out, changed, summary: parts.length ? parts.join(', ') : 'Nothing changed', warnings };
}

/** Runs an edit step on the outputs of the steps before it: only the file it belongs to changes. */
export function runEditStep(inputs: NamedFile[], step: EditStep): OpResult {
  if (step.off) return { outputs: inputs, changed: 0, summary: 'Switched off', warnings: [] };
  const i = step.file ?? 0;
  const target = inputs[i];
  if (!target) return { outputs: inputs, changed: 0, summary: 'Skipped: the file it belongs to is gone', warnings: ['The hand edit belongs to an output the steps before it no longer make.'] };
  const r = applyEdits(target.file, step.edits);
  const outputs = inputs.slice();
  outputs[i] = { name: target.name, file: r.file };
  return { outputs, changed: r.changed, summary: r.summary, warnings: r.warnings };
}

/** Runs any history step: an operation, or a hand edit. */
export function runAnyStep(inputs: NamedFile[], step: Step, ctx?: OpContext): OpResult {
  return isEditStep(step) ? runEditStep(inputs, step) : runStep(inputs, step, ctx);
}
