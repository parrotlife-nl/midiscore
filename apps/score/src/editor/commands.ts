/** Edits are commands on the score model (proposal §5.5, §7). Each returns a new model; the history keeps snapshots. */
import { barTicks, beatTicks, fracToTicks, parseChord, respell, spell, ticksToFrac, type KeySig } from '@miditools/core';
import {
  beamVoice,
  durTicks,
  newId,
  splitSpan,
  type BarContext,
  type ClefName,
  type Event,
  type Mark,
  type Note,
  type NoteEvent,
  type ScoreModel,
} from '@miditools/notation';

export interface Loc {
  pi: number;
  /** Staff within the part: 0, or 1 for the lower staff of a grand staff. */
  si: number;
  mi: number;
  /** Voice within the staff's bar: 0, or 1 for the lower voice where the staff has two. */
  vi: number;
  ei: number;
  event: Event;
  note?: Note;
}

export const clone = (s: ScoreModel): ScoreModel => structuredClone(s);

/** Find an event by event id or note id. */
export function locate(score: ScoreModel, id: string): Loc | null {
  for (let pi = 0; pi < score.parts.length; pi++) {
    const staves = score.parts[pi].staves;
    for (let si = 0; si < staves.length; si++) {
      const st = staves[si];
      for (let mi = 0; mi < st.measures.length; mi++) {
        for (let vi = 0; vi < st.measures[mi].voices.length; vi++) {
          const evs = st.measures[mi].voices[vi].events;
          for (let ei = 0; ei < evs.length; ei++) {
            const e = evs[ei];
            if (e.id === id) return { pi, si, mi, vi, ei, event: e, note: e.kind === 'note' && e.notes.length === 1 ? e.notes[0] : undefined };
            if (e.kind === 'note') {
              const n = e.notes.find((x) => x.id === id);
              if (n) return { pi, si, mi, vi, ei, event: e, note: n };
            }
          }
        }
      }
    }
  }
  return null;
}

/** Linear list of events of one voice of one staff, for navigation; bars without that voice add nothing. */
export function eventsOf(score: ScoreModel, pi: number, si: number, vi: number): { mi: number; e: Event }[] {
  return score.parts[pi].staves[si].measures.flatMap((m, mi) => (m.voices[vi]?.events ?? []).map((e) => ({ mi, e })));
}

export function neighbour(score: ScoreModel, id: string, dir: 1 | -1): string | null {
  const loc = locate(score, id);
  if (!loc) return null;
  const list = eventsOf(score, loc.pi, loc.si, loc.vi);
  const i = list.findIndex((x) => x.e.id === loc.event.id);
  const nx = list[i + dir];
  return nx ? nx.e.id : null;
}

export function staffNeighbour(score: ScoreModel, id: string, dir: 1 | -1): string | null {
  const loc = locate(score, id);
  if (!loc) return null;
  // Every staff and voice of this bar top to bottom, so the lower staff of a grand staff and a staff's lower voice
  // are reached like any other.
  const lanes = score.parts.flatMap((p, pi) => p.staves.flatMap((st, si) => st.measures[loc.mi].voices.map((_, vi) => ({ pi, si, vi }))));
  const to = lanes[lanes.findIndex((x) => x.pi === loc.pi && x.si === loc.si && x.vi === loc.vi) + dir];
  if (!to) return null;
  const evs = score.parts[to.pi].staves[to.si].measures[loc.mi].voices[to.vi].events;
  const at = fracToTicks(loc.event.at);
  let best = evs[0];
  for (const e of evs) if (fracToTicks(e.at) <= at) best = e;
  return best?.id ?? null;
}

/** The key in force at a bar: bar 1's key, or the last change before it. */
export function keyAt(score: ScoreModel, mi: number): KeySig {
  let k: KeySig = { fifths: 0, mode: 'major' };
  for (let i = 0; i <= mi; i++) if (score.measures[i]?.key) k = score.measures[i].key!;
  return k;
}

function markEdited(score: ScoreModel, mi: number) {
  if (score.measures[mi]) score.measures[mi].edited = true;
}

function rebeam(score: ScoreModel, pi: number, si: number, mi: number, vi = 0) {
  const st = score.parts[pi].staves[si];
  const v = st.measures[mi].voices[vi];
  if (v) beamVoice(v.events, beatTicks(score.measures[mi].meter), vi ? `${st.id}b${mi}v${vi}e` : `${st.id}b${mi}e`);
}

/** Pitch up/down. Tied continuations follow; drums move to the next drum-map instrument. */
export function changePitch(score: ScoreModel, id: string, delta: number): ScoreModel {
  const s = clone(score);
  const loc = locate(s, id);
  if (!loc || loc.event.kind !== 'note') return score;
  const part = s.parts[loc.pi];
  const targets = loc.note ? [loc.note] : loc.event.notes;
  for (const n of targets) {
    const oldPitch = n.pitch;
    if (part.drum && part.drumMap) {
      const entries = [...part.drumMap].sort((a, b) => a.position - b.position || a.notes[0] - b.notes[0]);
      const cur = entries.findIndex((d) => d.notes.includes(n.pitch));
      const nx = entries[Math.max(0, Math.min(entries.length - 1, (cur < 0 ? 0 : cur) + Math.sign(delta)))];
      n.pitch = nx.notes[0];
      const idx = 2 + nx.position;
      n.spelling = { step: 'CDEFGAB'[idx % 7], alter: 0, octave: 4 + Math.floor(idx / 7) };
      n.head = nx.head;
    } else {
      n.pitch = Math.max(0, Math.min(127, n.pitch + delta));
      n.spelling = spell(n.pitch, keyAt(s, loc.mi), Math.sign(delta));
      delete n.spellingLocked;
    }
    followTie(s, loc, oldPitch, n);
  }
  markEdited(s, loc.mi);
  return s;
}

/** Apply pitch/spelling of a note to the notes it is tied to. */
function followTie(s: ScoreModel, loc: Loc, oldPitch: number, n: Note) {
  if (!n.tieToNext) return;
  const list = eventsOf(s, loc.pi, loc.si, loc.vi);
  let i = list.findIndex((x) => x.e === loc.event);
  let cur: Note | undefined = n;
  while (cur?.tieToNext && i + 1 < list.length) {
    const nx = list[++i].e;
    if (nx.grace) continue;
    if (nx.kind !== 'note') break;
    const t: Note | undefined = nx.notes.find((x) => x.pitch === oldPitch);
    if (!t) break;
    t.pitch = n.pitch;
    t.spelling = { ...n.spelling };
    t.head = n.head;
    cur = t;
  }
}

export function respellNote(score: ScoreModel, id: string): ScoreModel {
  const s = clone(score);
  const loc = locate(s, id);
  if (!loc || loc.event.kind !== 'note' || s.parts[loc.pi].drum) return score;
  for (const n of loc.note ? [loc.note] : loc.event.notes) {
    n.spelling = respell(n.pitch, n.spelling);
    n.spellingLocked = true;
    followTie(s, loc, n.pitch, n);
  }
  markEdited(s, loc.mi);
  return s;
}

/**
 * Delete: a note of a chord is removed; a grace event goes, taking no time; otherwise the event becomes a rest, and
 * the grace notes before it go with it, as there is no note left for them to lead into.
 */
export function deleteNote(score: ScoreModel, id: string): ScoreModel {
  const s = clone(score);
  const loc = locate(s, id);
  if (!loc || loc.event.kind !== 'note') return score;
  const evs = s.parts[loc.pi].staves[loc.si].measures[loc.mi].voices[loc.vi].events;
  const e = loc.event;
  const one = !!loc.note && e.notes.length > 1;
  markEdited(s, loc.mi);
  if (e.grace) {
    if (one) e.notes = e.notes.filter((n) => n !== loc.note);
    else {
      evs.splice(loc.ei, 1);
      // A grace left on its own is written as a slashed 8th, as transcription writes a single one.
      let first = loc.ei;
      while (first > 0 && evs[first - 1].grace) first--;
      let last = loc.ei;
      while (last < evs.length && evs[last].grace) last++;
      if (last - first === 1) evs[first].dur = { base: 8, dots: 0 };
    }
    return s;
  }
  const removed = one ? [loc.note!] : e.notes;
  // untie notes that pointed at the removed ones; grace notes in between are never tied
  const list = eventsOf(s, loc.pi, loc.si, loc.vi);
  const i = list.findIndex((x) => x.e === e);
  const prev = list.slice(0, i).reverse().find((x) => !x.e.grace)?.e;
  if (prev?.kind === 'note') for (const pn of prev.notes) if (removed.some((r) => r.pitch === pn.pitch)) delete pn.tieToNext;
  if (one) e.notes = e.notes.filter((n) => n !== loc.note);
  else {
    let first = loc.ei;
    while (first > 0 && evs[first - 1].grace) first--;
    evs.splice(first, loc.ei - first + 1, { id: newId('r'), kind: 'rest', at: e.at, dur: { ...e.dur }, marks: [] });
    // A lower voice left without notes goes, as transcription leaves it out.
    if (loc.vi > 0 && !evs.some((x) => x.kind === 'note')) fillBar(s, loc.pi, loc.si, loc.mi, loc.vi);
    else rebeam(s, loc.pi, loc.si, loc.mi, loc.vi);
  }
  return s;
}

/** Enter a note on a rest: pitch from the previous note on the staff. */
export function enterNote(score: ScoreModel, id: string): ScoreModel {
  const s = clone(score);
  const loc = locate(s, id);
  if (!loc || loc.event.kind !== 'rest') return score;
  const part = s.parts[loc.pi];
  const list = eventsOf(s, loc.pi, loc.si, loc.vi);
  const i = list.findIndex((x) => x.e === loc.event);
  let pitch = part.drum ? 38 : 60;
  for (let j = i - 1; j >= 0; j--) {
    const e = list[j].e;
    if (e.kind === 'note') {
      pitch = e.notes[e.notes.length - 1].pitch;
      break;
    }
  }
  const evs = part.staves[loc.si].measures[loc.mi].voices[loc.vi].events;
  const r = loc.event;
  let dur = { ...r.dur };
  if (r.measureRest) {
    const m = s.measures[loc.mi].meter;
    const len = barTicks(m);
    dur = len === 1920 ? { base: 1, dots: 0 } : len === 1440 ? { base: 2, dots: 1 } : len === 960 ? { base: 2, dots: 0 } : { base: 4, dots: 0 };
  }
  let note: Note;
  if (part.drum) {
    const d = part.drumMap?.find((x) => x.notes.includes(pitch)) ?? part.drumMap?.[0];
    const idx = 2 + (d?.position ?? 5);
    note = { id: newId('m'), pitch: d?.notes.includes(pitch) ? pitch : d?.notes[0] ?? 38, vel: 90, spelling: { step: 'CDEFGAB'[idx % 7], alter: 0, octave: 4 + Math.floor(idx / 7) }, head: d?.head ?? 'normal' };
  } else note = { id: newId('m'), pitch, vel: 90, spelling: spell(pitch, keyAt(s, loc.mi)) };
  const ne: NoteEvent = { id: newId('n'), kind: 'note', at: r.at, dur, marks: [], notes: [note] };
  evs[loc.ei] = ne;
  if (r.measureRest) fillBar(s, loc.pi, loc.si, loc.mi, loc.vi);
  rebeam(s, loc.pi, loc.si, loc.mi, loc.vi);
  markEdited(s, loc.mi);
  return s;
}

function plainCtx(score: ScoreModel, mi: number): BarContext {
  const meter = score.measures[mi].meter;
  const length = barTicks(meter);
  const B = beatTicks(meter);
  const beats = [];
  for (let st = 0; st < length; st += B) beats.push({ start: st, length: Math.min(B, length - st), grid: '16' });
  return { meter, length, beats };
}

/**
 * Rebuild one voice of the bar: keep notes and their positions, refill gaps with properly split rests. A lower voice
 * with no notes left is removed.
 */
function fillBar(s: ScoreModel, pi: number, si: number, mi: number, vi = 0) {
  const voices = s.parts[pi].staves[si].measures[mi].voices;
  const evs = voices[vi].events;
  const ctx = plainCtx(s, mi);
  const notes = evs.filter((e) => e.kind === 'note').sort((a, b) => fracToTicks(a.at) - fracToTicks(b.at));
  const keepRests = evs.filter((e) => e.kind === 'rest' && e.dur.tuplet);
  const out: Event[] = [];
  let p = 0;
  const items = [...notes, ...keepRests].sort((a, b) => fracToTicks(a.at) - fracToTicks(b.at));
  for (const e of items) {
    const st = fracToTicks(e.at);
    if (st > p) for (const pc of splitSpan(ctx, p, st, 'rest')) out.push({ id: newId('r'), kind: 'rest', at: ticksToFrac(pc.at), dur: pc.dur, marks: [] });
    if (st < p) continue; // overlapped, dropped
    out.push(e);
    p = st + durTicks(e);
  }
  if (p < ctx.length) for (const pc of splitSpan(ctx, p, ctx.length, 'rest')) out.push({ id: newId('r'), kind: 'rest', at: ticksToFrac(pc.at), dur: pc.dur, marks: [] });
  if (!out.some((e) => e.kind === 'note')) {
    if (vi > 0) {
      voices.splice(vi, 1);
      return;
    }
    evs.splice(0, evs.length, { id: newId('r'), kind: 'rest', at: { n: 0, d: 1 }, dur: { base: 1, dots: 0 }, marks: [], measureRest: true });
    return;
  }
  evs.splice(0, evs.length, ...out);
}

/**
 * Change duration within the bar. Longer takes time from the following events (they are shortened or removed);
 * shorter leaves a rest.
 */
export function setDuration(score: ScoreModel, id: string, base: number, dots?: number): ScoreModel {
  const s = clone(score);
  const loc = locate(s, id);
  if (!loc) return score;
  const e = loc.event;
  // A grace note takes no time, so it has no length to change.
  if (e.grace || e.dur.tuplet || (e.kind === 'rest' && e.measureRest)) return score;
  const evs = s.parts[loc.pi].staves[loc.si].measures[loc.mi].voices[loc.vi].events;
  const barLen = barTicks(s.measures[loc.mi].meter);
  const start = fracToTicks(e.at);
  const newDur = { base, dots: dots ?? 0 };
  const len = durTicks({ ...e, dur: newDur } as Event);
  if (start + len > barLen) return score; // does not fit in the bar
  e.dur = newDur;
  const end = start + len;
  // events after: remove covered, shorten partially covered notes into rests
  for (let i = evs.length - 1; i > loc.ei; i--) {
    const x = evs[i];
    const xs = fracToTicks(x.at);
    const xe = xs + durTicks(x);
    if (xs >= end) continue;
    // covered or partially covered: removed; the remainder of a partly covered event becomes a rest via fillBar
    if (xe > xs) evs.splice(i, 1);
  }
  if (e.kind === 'note') for (const n of e.notes) if (n.tieToNext && end < barLen) delete n.tieToNext;
  fillBar(s, loc.pi, loc.si, loc.mi, loc.vi);
  rebeam(s, loc.pi, loc.si, loc.mi, loc.vi);
  markEdited(s, loc.mi);
  return s;
}

/**
 * Move a note to the other voice of its staff, at the same place and length (two voices per staff): a single note
 * of a chord goes on its own, otherwise the whole event. It joins a chord there that starts and ends with it (note
 * ids are kept, so a selection by note follows); any other note or a tuplet in the way is the user's to move first,
 * since filling the bar would drop whatever overlaps. Ties into and out of the moved notes are dropped, since a tie
 * can't cross between voices.
 */
export function moveToVoice(score: ScoreModel, id: string): ScoreModel | string {
  const s = clone(score);
  const loc = locate(s, id);
  if (!loc || loc.event.kind !== 'note') return score;
  if (s.parts[loc.pi].drum) return 'A drum staff has one voice.';
  const e = loc.event;
  if (e.dur.tuplet) return 'Notes in a tuplet stay in their voice.';
  if (e.grace) return 'A grace note stays with the note it leads into.';
  const sm = s.parts[loc.pi].staves[loc.si].measures[loc.mi];
  const to = loc.vi === 0 ? 1 : 0;
  const start = fracToTicks(e.at);
  const end = start + durTicks(e);
  const dst = sm.voices[to]?.events ?? [];
  const join = dst.find((x) => x.kind === 'note' && fracToTicks(x.at) === start && durTicks(x) === durTicks(e)) as NoteEvent | undefined;
  const over = (x: Event) => x !== join && fracToTicks(x.at) < end && fracToTicks(x.at) + durTicks(x) > start;
  const other = to ? 'lower' : 'upper';
  if (dst.some((x) => over(x) && x.kind === 'note')) return `The ${other} voice already has a note there.`;
  if (dst.some((x) => over(x) && x.dur.tuplet)) return `The ${other} voice has a tuplet there.`;
  const whole = !(loc.note && e.notes.length > 1);
  const moving = whole ? e.notes : [loc.note!];
  const list = eventsOf(s, loc.pi, loc.si, loc.vi);
  // The tie comes from the note before any grace notes leading into this one.
  const prev = list.slice(0, list.findIndex((x) => x.e === e)).reverse().find((x) => !x.e.grace);
  if (prev?.e.kind === 'note') {
    for (const pn of prev.e.notes) if (pn.tieToNext && moving.some((m) => m.pitch === pn.pitch)) {
      delete pn.tieToNext;
      markEdited(s, prev.mi);
    }
  }
  for (const n of moving) delete n.tieToNext;
  const src = sm.voices[loc.vi].events;
  // A whole event takes the grace notes that lead into it along.
  let graces: Event[] = [];
  if (whole) {
    let first = loc.ei;
    while (first > 0 && src[first - 1].grace) first--;
    graces = src.splice(first, loc.ei - first + 1, { id: newId('r'), kind: 'rest', at: e.at, dur: { ...e.dur }, marks: [] }).slice(0, -1);
  } else e.notes = e.notes.filter((n) => n !== loc.note);
  if (!sm.voices[to]) sm.voices[to] = { events: [] };
  const target = sm.voices[to].events;
  if (join) {
    // A pitch the chord already has sounds once; the moved event's marks come along.
    join.notes.push(...moving.filter((m) => !join.notes.some((n) => n.pitch === m.pitch)));
    join.notes.sort((a, b) => a.pitch - b.pitch);
    if (whole) join.marks = [...new Set([...join.marks, ...e.marks])];
    target.splice(target.indexOf(join), 0, ...graces);
  } else target.push(...graces, whole ? e : { id: newId('n'), kind: 'note', at: { ...e.at }, dur: { ...e.dur }, marks: [], notes: moving });
  // Fill the target first: when the source is the lower voice and empties, filling it removes it and shifts indexes.
  fillBar(s, loc.pi, loc.si, loc.mi, to);
  rebeam(s, loc.pi, loc.si, loc.mi, to);
  fillBar(s, loc.pi, loc.si, loc.mi, loc.vi);
  rebeam(s, loc.pi, loc.si, loc.mi, loc.vi);
  markEdited(s, loc.mi);
  return s;
}

export function toggleDot(score: ScoreModel, id: string): ScoreModel {
  const loc = locate(score, id);
  if (!loc) return score;
  return setDuration(score, id, loc.event.dur.base, loc.event.dur.dots ? 0 : 1);
}

export function toggleTie(score: ScoreModel, id: string): ScoreModel {
  const s = clone(score);
  const loc = locate(s, id);
  if (!loc || loc.event.kind !== 'note' || loc.event.grace || s.parts[loc.pi].drum) return score;
  const targets = loc.note ? [loc.note] : loc.event.notes;
  const on = !targets.every((n) => n.tieToNext);
  for (const n of targets) {
    if (on) n.tieToNext = true;
    else delete n.tieToNext;
  }
  markEdited(s, loc.mi);
  return s;
}

/** The first event of the tie chain the event belongs to (grace notes in between are skipped), with its bar. */
export function tieChainStart(score: ScoreModel, id: string): { e: NoteEvent; mi: number } | null {
  const loc = locate(score, id);
  if (!loc || loc.event.kind !== 'note') return null;
  const list = eventsOf(score, loc.pi, loc.si, loc.vi);
  let i = list.findIndex((x) => x.e === loc.event);
  for (;;) {
    const pv = list.slice(0, i).reverse().find((x) => !x.e.grace);
    // As engraving draws it: a chain continues while the chord's first note is tied.
    if (pv?.e.kind !== 'note' || !pv.e.notes[0].tieToNext) break;
    i = list.indexOf(pv);
  }
  return { e: list[i].e as NoteEvent, mi: list[i].mi };
}

/**
 * Toggle a mark on the event. A trill goes on the first note of a tie chain, which carries it over the whole chain,
 * and not on drums or grace notes.
 */
export function toggleMark(score: ScoreModel, id: string, mark: Mark): ScoreModel {
  const s = clone(score);
  const loc = locate(s, id);
  if (!loc || loc.event.kind !== 'note') return score;
  if (mark === 'trill' && (loc.event.grace || s.parts[loc.pi].drum)) return score;
  const { e, mi } = mark === 'trill' ? tieChainStart(s, id)! : { e: loc.event, mi: loc.mi };
  e.marks = e.marks.includes(mark) ? e.marks.filter((m) => m !== mark) : [...e.marks, mark];
  markEdited(s, mi);
  return s;
}

export function toggleGhost(score: ScoreModel, id: string): ScoreModel {
  const s = clone(score);
  const loc = locate(s, id);
  if (!loc || loc.event.kind !== 'note') return score;
  const targets = loc.note ? [loc.note] : loc.event.notes;
  const on = !targets.every((n) => n.ghost);
  for (const n of targets) {
    if (on) n.ghost = true;
    else delete n.ghost;
  }
  markEdited(s, loc.mi);
  return s;
}

export function setClef(score: ScoreModel, partId: string, si: number, clef: ClefName): ScoreModel {
  const s = clone(score);
  const st = s.parts.find((x) => x.id === partId)?.staves[si];
  if (!st) return score;
  st.clefs = [{ measure: 0, at: { n: 0, d: 1 }, clef }];
  return s;
}

const sameKey = (a: KeySig, b: KeySig) => a.fifths === b.fifths && a.mode === b.mode;

/**
 * Set the key from bar `from` up to the next bar with its own key. Bar 1 always carries a key; elsewhere, choosing
 * the key already in force removes the change, and a later change to the same key is dropped as redundant.
 * A change from bar 2 on marks its bar edited, so re-transcribing warns before it is lost and a range
 * re-transcription keeps it.
 */
export function setKey(score: ScoreModel, key: KeySig, from = 0): ScoreModel {
  const s = clone(score);
  applyKey(s, key, from);
  if (from > 0) markEdited(s, from);
  return s;
}

/**
 * Write the key into `s` and respell the notes up to the next change, except spellings the user locked. A note tied
 * across the start of the range keeps the spelling it is tied from: one sound, one name.
 */
function applyKey(s: ScoreModel, key: KeySig, from: number) {
  if (from > 0 && sameKey(keyAt(s, from - 1), key)) delete s.measures[from].key;
  else s.measures[from].key = key;
  let to = from + 1;
  for (; to < s.measures.length; to++) {
    const k = s.measures[to].key;
    if (!k) continue;
    if (!sameKey(k, key)) break;
    delete s.measures[to].key;
  }
  for (const [pi, p] of s.parts.entries()) {
    if (p.drum) continue;
    // Every voice (a staff has at most two): the lower one is respelled like the upper one, each along its own line.
    for (let si = 0; si < p.staves.length; si++) for (let vi = 0; vi < 2; vi++) eventsOf(s, pi, si, vi).forEach(({ mi, e }, i, list) => {
      if (e.kind !== 'note' || mi < from || mi >= to) return;
      // Grace notes are never tied and only ornament: ties and the line's direction come from the timed notes.
      const prev = e.grace ? undefined : list.slice(0, i).reverse().find((x) => !x.e.grace);
      for (const n of e.notes) {
        if (n.spellingLocked) continue;
        const tiedFrom = prev && prev.mi < from && prev.e.kind === 'note' ? prev.e.notes.find((x) => x.tieToNext && x.pitch === n.pitch) : undefined;
        if (tiedFrom) {
          n.spelling = { ...tiedFrom.spelling };
          continue;
        }
        const nx = list.slice(i + 1).find((x) => x.e.kind === 'note' && !x.e.grace)?.e as NoteEvent | undefined;
        const step = nx ? nx.notes[0].pitch - n.pitch : 0;
        const dir = Math.abs(step) <= 2 ? Math.sign(step) : 0;
        n.spelling = spell(n.pitch, key, dir);
      }
    });
  }
}

/** The tempo in force at a bar (quarter notes per minute): the last tempo set at or before it; 120 when none is. */
export function tempoAt(score: ScoreModel, mi: number): number {
  let t = 120;
  for (let i = 0; i <= mi; i++) if (score.measures[i]?.tempo !== undefined) t = score.measures[i].tempo!;
  return t;
}

/**
 * Set a tempo change at bar `from` (bar 2 on; bar 1's tempo comes from the recording or the file). Setting the tempo
 * already in force removes the change, and a later change to the same tempo is dropped as redundant. The bar is
 * marked edited, so re-transcribing warns first and keeps the user's tempo there.
 */
export function setTempo(score: ScoreModel, bpm: number, from: number): ScoreModel | string {
  if (from < 1 || from >= score.measures.length) return 'A tempo change starts at bar 2 or later.';
  if (!(bpm >= 20 && bpm <= 400)) return 'Tempo must be between 20 and 400.';
  const s = clone(score);
  // Tempos from a clock or a MIDI file aren't round: compare as the marking shows them, to 0.1.
  const same = (a: number, b: number) => Math.round(a * 10) === Math.round(b * 10);
  if (same(tempoAt(s, from - 1), bpm)) delete s.measures[from].tempo;
  else s.measures[from].tempo = bpm;
  const next = s.measures.findIndex((m, mi) => mi > from && m.tempo !== undefined);
  if (next > 0 && same(s.measures[next].tempo!, bpm)) delete s.measures[next].tempo;
  markEdited(s, from);
  return s;
}

/** Add, change (text) or delete (null/empty) the chord symbol at a position. */
export function setChord(score: ScoreModel, mi: number, atTicks: number, text: string | null): ScoreModel | string {
  const s = clone(score);
  const at = ticksToFrac(atTicks);
  const i = s.harmony.findIndex((h) => h.measure === mi && fracToTicks(h.at) === atTicks);
  if (!text || !text.trim()) {
    if (i >= 0) s.harmony.splice(i, 1);
    return s;
  }
  const sym = parseChord(text);
  if (!sym) return `Not a chord symbol: "${text}"`;
  if (i >= 0) s.harmony[i].symbol = sym;
  else {
    s.harmony.push({ measure: mi, at, symbol: sym });
    s.harmony.sort((a, b) => a.measure - b.measure || fracToTicks(a.at) - fracToTicks(b.at));
  }
  markEdited(s, mi);
  return s;
}

export function setTitle(score: ScoreModel, title: string, composer?: string): ScoreModel {
  const s = clone(score);
  s.meta.title = title;
  s.meta.composer = composer || undefined;
  return s;
}

/** Undo/redo with model snapshots. */
export class History {
  private past: ScoreModel[] = [];
  private future: ScoreModel[] = [];
  constructor(public current: ScoreModel) {}
  apply(next: ScoreModel): boolean {
    if (next === this.current) return false;
    this.past.push(this.current);
    if (this.past.length > 200) this.past.shift();
    this.future = [];
    this.current = next;
    return true;
  }
  undo(): boolean {
    const p = this.past.pop();
    if (!p) return false;
    this.future.push(this.current);
    this.current = p;
    return true;
  }
  redo(): boolean {
    const f = this.future.pop();
    if (!f) return false;
    this.past.push(this.current);
    this.current = f;
    return true;
  }
  get canUndo() {
    return this.past.length > 0;
  }
  get canRedo() {
    return this.future.length > 0;
  }
}

/**
 * Re-transcribe a bar range: take bars from the fresh transcription, keep edited bars outside the range (and inside
 * it unless forced) when the bar layout is unchanged.
 */
export function mergeRetranscribed(old: ScoreModel, fresh: ScoreModel, from: number, to: number, overwriteEdited: boolean): ScoreModel {
  const s = clone(fresh);
  const sameLayout = old.measures.length === s.measures.length && old.measures.every((m, i) => m.meter.count === s.measures[i].meter.count && m.meter.unit === s.measures[i].meter.unit);
  if (!sameLayout) return s;
  for (let mi = 0; mi < s.measures.length; mi++) {
    const inRange = mi >= from && mi <= to;
    const keepOld = !inRange || (old.measures[mi].edited && !overwriteEdited);
    if (!keepOld) continue;
    s.measures[mi] = { ...old.measures[mi], key: s.measures[mi].key ?? old.measures[mi].key };
    for (const p of s.parts) {
      const op = old.parts.find((x) => x.id === p.id);
      if (op && op.staves.length === p.staves.length) p.staves.forEach((st, si) => (st.measures[mi] = structuredClone(op.staves[si].measures[mi])));
    }
    s.harmony = s.harmony.filter((h) => h.measure !== mi).concat(old.harmony.filter((h) => h.measure === mi));
  }
  s.harmony.sort((a, b) => a.measure - b.measure || fracToTicks(a.at) - fracToTicks(b.at));
  // Transcription sets only the opening key; the user's key changes carry over and respell the fresh bars after them.
  old.measures.forEach((m, mi) => {
    if (mi > 0 && m.key) applyKey(s, m.key, mi);
  });
  // Transcription writes tempo changes from the clock; in a bar the user edited, the user's tempo (or its removal) wins.
  old.measures.forEach((m, mi) => {
    if (mi === 0 || !m.edited) return;
    if (m.tempo === undefined) delete s.measures[mi].tempo;
    else s.measures[mi].tempo = m.tempo;
  });
  s.meta = { ...old.meta, swing: s.meta.swing };
  return s;
}
