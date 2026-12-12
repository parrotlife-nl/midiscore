/**
 * The roll's keyboard: which key does what, and the edits an arrow-key nudge makes. Pure, so the key map and every
 * nudge's outcome are testable without a canvas.
 */
import type { RollEdit } from './edit';
import type { RollNote } from './model';

/** What a nudge changes: start times, pitches (drum notes by row), or ends. */
export type NudgeKind = 'time' | 'pitch' | 'length' | 'velocity';

/** What a key asks the roll to do. */
export type RollKeyAction =
  | { do: 'selectAll' | 'selectNone' | 'copy' | 'cut' | 'paste' | 'duplicate' | 'delete' }
  /** One step in `dir`: a grid step in time or length (`fine`: a tick), a semitone in pitch (`octave`: 12), one in velocity. */
  | { do: 'nudge'; kind: NudgeKind; dir: 1 | -1; fine?: boolean; octave?: boolean };

type Keys = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>;

const MOD_KEYS: Record<string, RollKeyAction['do']> = { a: 'selectAll', c: 'copy', x: 'cut', v: 'paste', d: 'duplicate' };

/** The action of a key press, or null for keys the roll leaves alone. */
export function rollKeyAction(e: Keys): RollKeyAction | null {
  const mod = e.ctrlKey || e.metaKey;
  const k = e.key;
  if (mod && !e.altKey && k.length === 1) {
    // Shift only with A: Ctrl+Shift+C and friends belong to the browser.
    const act = MOD_KEYS[k.toLowerCase()];
    return act && (!e.shiftKey || act === 'selectAll') ? { do: act } as RollKeyAction : null;
  }
  if (k === 'Escape' && !mod) return { do: 'selectNone' };
  if ((k === 'Delete' || k === 'Backspace') && !mod && !e.altKey) return { do: 'delete' };
  const h = k === 'ArrowLeft' ? -1 : k === 'ArrowRight' ? 1 : 0;
  const v = k === 'ArrowDown' ? -1 : k === 'ArrowUp' ? 1 : 0;
  if (h && !e.shiftKey) {
    if (mod) return e.altKey ? null : { do: 'nudge', kind: 'length', dir: h };
    return { do: 'nudge', kind: 'time', dir: h, fine: e.altKey };
  }
  if (v && !mod && e.altKey) return e.shiftKey ? null : { do: 'nudge', kind: 'velocity', dir: v };
  if (v && !mod) return { do: 'nudge', kind: 'pitch', dir: v, octave: e.shiftKey };
  return null;
}

/** How far a run of nudges has gone: ticks for time and length, semitones and drum rows (up is positive) for pitch, steps for velocity. */
export interface NudgeTotal {
  by: number;
  rows: number;
}

/**
 * The edits that take `base` (the notes before the first nudge of a run) to `want`, clamped as the mouse clamps:
 * nothing before tick 0, velocities inside 1–127 with their differences kept, pitches inside 0–127 with the selection's intervals kept, drum notes on their lane's rows,
 * ends at least `min` after their starts. Returns the edits and the total actually reached, so a run pressed past a
 * limit turns back at once. `drumRows` gives a drum note's lane rows, top (highest) first.
 */
export function nudgeEdits(
  base: readonly RollNote[], kind: NudgeKind, want: NudgeTotal, min: number, drumRows: (n: RollNote) => readonly number[] | undefined,
): { edits: RollEdit[]; total: NudgeTotal } {
  if (kind === 'time') {
    const by = Math.max(want.by, -Math.min(...base.map((n) => n.start)));
    return { edits: by ? base.map((n) => ({ kind: 'move', id: n.id, dt: by, dp: 0 })) : [], total: { by, rows: 0 } };
  }
  if (kind === 'velocity') {
    const by = Math.max(1 - Math.min(...base.map((n) => n.vel)), Math.min(127 - Math.max(...base.map((n) => n.vel)), want.by)) || 0;
    return { edits: by ? base.map((n) => ({ kind: 'velocity', id: n.id, vel: n.vel + by })) : [], total: { by, rows: 0 } };
  }
  if (kind === 'length') {
    const slack = Math.max(0, ...base.map((n) => n.end - n.start - min));
    const by = Math.max(want.by, -slack);
    const edits: RollEdit[] = [];
    for (const n of base) {
      const end = Math.max(n.start + min, n.end + by);
      if (end !== n.end) edits.push({ kind: 'resize', id: n.id, end });
    }
    return { edits, total: { by, rows: 0 } };
  }
  let lo = 127;
  let hi = 0;
  let up = Infinity;
  let down = Infinity;
  for (const n of base) {
    const rows = drumRows(n);
    if (rows) {
      const r = rows.indexOf(n.pitch);
      up = Math.min(up, r);
      down = Math.min(down, rows.length - 1 - r);
    } else {
      lo = Math.min(lo, n.pitch);
      hi = Math.max(hi, n.pitch);
    }
  }
  const by = lo > hi ? 0 : Math.max(-lo, Math.min(127 - hi, want.by)) || 0;
  const rows = up === Infinity ? 0 : Math.max(-down, Math.min(up, want.rows)) || 0;
  const edits: RollEdit[] = [];
  for (const n of base) {
    const lane = drumRows(n);
    const dp = lane ? lane[lane.indexOf(n.pitch) - rows] - n.pitch : by;
    if (dp) edits.push({ kind: 'move', id: n.id, dt: 0, dp });
  }
  return { edits, total: { by, rows } };
}

/** A note after `edits`, or the note itself when none of them touch it. */
export function applyEdits(n: RollNote, edits: readonly RollEdit[]): RollNote {
  let out = n;
  for (const e of edits) {
    if (e.kind === 'add' || e.id !== n.id) continue;
    if (e.kind === 'move') out = { ...out, start: out.start + e.dt, end: out.end + e.dt, pitch: out.pitch + e.dp };
    else if (e.kind === 'resize') out = { ...out, end: e.end };
    else if (e.kind === 'velocity') out = { ...out, vel: e.vel };
  }
  return out;
}
