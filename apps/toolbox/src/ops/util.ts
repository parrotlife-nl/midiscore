/** Building blocks shared by the operations: copying, scope tests, editing events by index and results. */
import { isNoteOff, pairNotes, type Note } from '../notes';
import type { EventData, MidiFileModel, NamedFile, OpContext, OpResult, Options, Scope, TEvent } from '../types';

export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

export const clone = (f: MidiFileModel): MidiFileModel => structuredClone(f);

/** Whether a scope (empty fields mean everything) includes a track, a channel and a tick. */
export function inScope(scope: Scope | undefined, track: number, tick: number, ch?: number): boolean {
  if (!scope) return true;
  if (scope.tracks?.length && !scope.tracks.includes(track)) return false;
  if (ch !== undefined && scope.channels?.length && !scope.channels.includes(ch)) return false;
  if (scope.range && (tick < scope.range[0] || tick >= scope.range[1])) return false;
  return true;
}

export const noteInScope = (scope: Scope | undefined, n: Note): boolean => inScope(scope, n.track, n.start, n.ch);

/** Equal ticks: note-offs first, so a note ending where the same pitch starts again is not cut off. */
export const rank = (e: TEvent) => (isNoteOff(e.ev) ? 0 : 1);

/**
 * Edits a copy of a file by event index (indices from `pairNotes` on the original stay valid until `done`).
 * Touched tracks are re-sorted by tick; untouched tracks keep their exact order.
 */
export class Editor {
  readonly file: MidiFileModel;
  private touched = new Set<number>();
  private dropped = new Map<number, Set<number>>();

  constructor(src: MidiFileModel) {
    this.file = clone(src);
  }
  at([t, i]: [number, number]): TEvent {
    return this.file.tracks[t].events[i];
  }
  setTick(at: [number, number], tick: number): void {
    this.at(at).tick = Math.max(0, Math.round(tick));
    this.touched.add(at[0]);
  }
  touch(track: number): void {
    this.touched.add(track);
  }
  remove([t, i]: [number, number]): void {
    if (!this.dropped.has(t)) this.dropped.set(t, new Set());
    this.dropped.get(t)!.add(i);
    this.touched.add(t);
  }
  insert(track: number, e: TEvent): void {
    this.file.tracks[track].events.push(e);
    this.touched.add(track);
  }
  done(): MidiFileModel {
    for (const t of this.touched) {
      const tr = this.file.tracks[t];
      const drop = this.dropped.get(t);
      const kept = drop ? tr.events.filter((_, i) => !drop.has(i)) : tr.events;
      tr.events = kept.map((e, i) => ({ e, i })).sort((a, b) => a.e.tick - b.e.tick || rank(a.e) - rank(b.e) || a.i - b.i).map((x) => x.e);
    }
    return this.file;
  }
}

export function result(outputs: NamedFile[], changed: number, summary: string, warnings: string[] = []): OpResult {
  return { outputs, changed, summary, warnings };
}

/** Lifts a one-file operation to the Operation signature: each input separately, results combined. */
export function perFile(fn: (f: NamedFile, o: Options, s?: Scope, ctx?: OpContext) => OpResult) {
  return (inputs: NamedFile[], o: Options, s?: Scope, ctx?: OpContext): OpResult => combine(inputs.map((f) => ({ name: f.name, r: fn(f, o, s, ctx) })));
}

export function combine(parts: { name: string; r: OpResult }[]): OpResult {
  if (parts.length === 1) return parts[0].r;
  return {
    outputs: parts.flatMap((p) => p.r.outputs),
    changed: parts.reduce((s, p) => s + p.r.changed, 0),
    summary: parts.map((p) => `${p.name}: ${p.r.summary}`).join('; '),
    warnings: parts.flatMap((p) => p.r.warnings.map((w) => `${p.name}: ${w}`)),
    ...(parts.some((p) => p.r.findings) ? { findings: parts.flatMap((p) => p.r.findings ?? []) } : {}),
  };
}

export const num = (o: Options, k: string): number => Number(o[k]);
export const str = (o: Options, k: string): string => String(o[k]);

/** A file name safe on every system. */
export const safeName = (s: string): string => s.replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').trim() || 'track';

/** Small seeded generator, so a "random" step gives the same result every time the history is recomputed. */
export function rng(seed: number): () => number {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Output names stay unique within one result: a repeated name gets -2, -3… */
export function uniqueNames(files: NamedFile[]): NamedFile[] {
  const seen = new Map<string, number>();
  return files.map((f) => {
    const n = (seen.get(f.name) ?? 0) + 1;
    seen.set(f.name, n);
    return n === 1 ? f : { ...f, name: `${f.name}-${n}` };
  });
}

/** Set-up events a later section keeps at its tick 0: every one of these… */
const CHASE_ALL = new Set(['trackName', 'instrumentName', 'portPrefix', 'channelPrefix', 'sequenceNumber', 'copyrightNotice', 'sysEx', 'endSysEx', 'sequencerSpecific']);
/** …and only the last of these (per channel and controller), so the section starts with the sound and tempo it had. */
function chaseKey(e: EventData): string | null {
  if (CHASE_ALL.has(e.type)) return '';
  switch (e.type) {
    case 'setTempo':
    case 'timeSignature':
    case 'keySignature':
      return e.type;
    case 'programChange': return `p${e.channel}`;
    case 'controller': return `c${e.channel}:${e.controllerType}`;
    case 'pitchBend': return `b${e.channel}`;
    case 'channelAftertouch': return `a${e.channel}`;
    default: return null; // markers, text, lyrics and polyphonic aftertouch belong to their moment (or note)
  }
}

/** Text-like events that mark a moment: before a cut they cannot be moved anywhere sensible, so they are left out and counted. */
const MOMENT: Record<string, [string, string]> = { marker: ['marker', 'markers'], cuePoint: ['cue point', 'cue points'], lyrics: ['lyric', 'lyrics'], text: ['text event', 'text events'] };

/**
 * The part of a file from tick a (inclusive) to b (exclusive), moved to start at 0. Notes belong to the part they
 * start in; with `cut`, notes sounding across an edge are cut there instead (and one already sounding at a starts
 * at 0). Set-up events before a (names, SysEx, the last tempo, meter, key, program, controller, bend and channel
 * pressure values) are kept at tick 0. Markers, lyrics and text before a are left out; `leftOut` says how many, as a
 * warning, or is empty.
 */
export function sliceFile(file: MidiFileModel, a: number, b: number, cut: boolean): { file: MidiFileModel; leftOut: string } {
  const notes = pairNotes(file);
  const moments = new Map<string, number>();
  const tracks = file.tracks.map((t, ti) => {
    const paired = new Set<number>();
    const items: { tick: number; i: number; ev: EventData }[] = [];
    for (const n of notes) {
      if (n.track !== ti) continue;
      paired.add(n.on[1]);
      if (n.off) paired.add(n.off[1]);
      const inside = n.start >= a && n.start < b;
      if (!inside && !(cut && n.start < a && n.end > a)) continue;
      items.push({ tick: Math.max(n.start, a) - a, i: n.on[1], ev: t.events[n.on[1]].ev });
      if (n.off) items.push({ tick: (cut ? Math.min(n.end, b) : n.end) - a, i: n.off[1], ev: t.events[n.off[1]].ev });
    }
    const last = new Map<string, number>();
    t.events.forEach((e, i) => {
      if (paired.has(i)) return;
      if (e.tick >= a) {
        if (e.tick < b) items.push({ tick: e.tick - a, i, ev: e.ev });
        return;
      }
      const k = chaseKey(e.ev);
      if (k === '') items.push({ tick: 0, i, ev: e.ev });
      else if (k !== null) last.set(k, i);
      else if (MOMENT[e.ev.type]) moments.set(e.ev.type, (moments.get(e.ev.type) ?? 0) + 1);
    });
    for (const i of last.values()) items.push({ tick: 0, i, ev: t.events[i].ev });
    items.sort((x, y) => x.tick - y.tick || rank(x) - rank(y) || x.i - y.i);
    return { events: items.map((x) => ({ tick: x.tick, ev: structuredClone(x.ev) })), end: Math.max(0, Math.min(t.end, b) - a) };
  });
  const counts = Object.entries(MOMENT).flatMap(([type, [one, many]]) => (moments.has(type) ? [plural(moments.get(type)!, one, many)] : []));
  const total = [...moments.values()].reduce((x, y) => x + y, 0);
  const list = counts.length > 1 ? `${counts.slice(0, -1).join(', ')} and ${counts.at(-1)}` : (counts[0] ?? '');
  const leftOut = total ? `${list} before the cut ${total === 1 ? 'was' : 'were'} left out.` : '';
  return { file: { format: file.format, division: structuredClone(file.division), tracks, chunks: structuredClone(file.chunks) }, leftOut };
}

/**
 * Gives notes new pitches, with their polyphonic aftertouch; `to` returns the new pitch or null to drop the note.
 * Notes follow their start for the scope; tracks in `skip` are left alone.
 */
export function remapPitches(file: MidiFileModel, scope: Scope | undefined, to: (pitch: number, track: number) => number | null, skip = new Set<number>()) {
  const ed = new Editor(file);
  let moved = 0;
  let dropped = 0;
  for (const n of pairNotes(file)) {
    if (skip.has(n.track) || !noteInScope(scope, n)) continue;
    const p = to(n.pitch, n.track);
    if (p === n.pitch) continue;
    if (p === null) {
      ed.remove(n.on);
      if (n.off) ed.remove(n.off);
      dropped++;
      continue;
    }
    for (const at of n.off ? [n.on, n.off] : [n.on]) (ed.at(at).ev as { noteNumber: number }).noteNumber = p;
    moved++;
  }
  file.tracks.forEach((t, ti) =>
    t.events.forEach((e, i) => {
      if (e.ev.type !== 'noteAftertouch' || skip.has(ti) || !inScope(scope, ti, e.tick, e.ev.channel)) return;
      const p = to(e.ev.noteNumber, ti);
      if (p === null) ed.remove([ti, i]);
      else (ed.at([ti, i]).ev as { noteNumber: number }).noteNumber = p;
    }),
  );
  return { file: ed.done(), moved, dropped };
}

/** Parses "a=b" pairs separated by commas, semicolons or new lines; returns the bad entry when one does not parse. */
export function parsePairs(text: string, valid: (n: number) => boolean): { pairs: [number, number][]; bad?: string } {
  const pairs: [number, number][] = [];
  for (const raw of text.split(/[,;\n]+/)) {
    const s = raw.trim();
    if (!s) continue;
    const m = /^(\d+)\s*(?:=|->|>)\s*(\d+)$/.exec(s);
    if (!m || !valid(Number(m[1])) || !valid(Number(m[2]))) return { pairs, bad: s };
    pairs.push([Number(m[1]), Number(m[2])]);
  }
  return { pairs };
}
