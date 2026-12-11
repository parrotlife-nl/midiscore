/** Building blocks shared by the operations: copying, scope tests, editing events by index and results. */
import { isNoteOff, type Note } from '../notes';
import type { MidiFileModel, NamedFile, OpResult, Options, Scope, TEvent } from '../types';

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
const rank = (e: TEvent) => (isNoteOff(e.ev) ? 0 : 1);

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
export function perFile(fn: (f: NamedFile, o: Options, s?: Scope) => OpResult) {
  return (inputs: NamedFile[], o: Options, s?: Scope): OpResult => combine(inputs.map((f) => ({ name: f.name, r: fn(f, o, s) })));
}

export function combine(parts: { name: string; r: OpResult }[]): OpResult {
  if (parts.length === 1) return parts[0].r;
  return {
    outputs: parts.flatMap((p) => p.r.outputs),
    changed: parts.reduce((s, p) => s + p.r.changed, 0),
    summary: parts.map((p) => `${p.name}: ${p.r.summary}`).join('; '),
    warnings: parts.flatMap((p) => p.r.warnings.map((w) => `${p.name}: ${w}`)),
  };
}

export const num = (o: Options, k: string): number => Number(o[k]);
export const str = (o: Options, k: string): string => String(o[k]);

/** A file name safe on every system. */
export const safeName = (s: string): string => s.replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').trim() || 'track';
