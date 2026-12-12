// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EditableRoll, applyEdits, nudgeEdits, rollKeyAction, type RollData, type RollEdit, type RollMerge, type RollNote,
} from '@miditools/ui';

const PPQ = 480;
let seq = 0;
const note = (track: number, ch: number, pitch: number, start: number, end: number, vel = 100): RollNote => ({ id: `n${seq++}`, track, ch, pitch, vel, start, end });

function sample(): RollData {
  seq = 0;
  const notes = [
    note(0, 0, 60, 0, 480),
    note(0, 0, 64, 480, 960, 90),
    note(0, 0, 67, 960, 1920, 80),
    note(1, 9, 36, 0, 120),
    note(1, 9, 38, 480, 600),
    note(1, 9, 36, 960, 1080),
    note(0, 1, 48, 0, 1920),
  ];
  return { notes, ppq: PPQ, meters: [{ tick: 0, count: 4, unit: 4 }], length: 1920, trackNames: ['Keys', 'Drums'] };
}

describe('roll key map', () => {
  const k = (key: string, m: { ctrl?: boolean; meta?: boolean; alt?: boolean; shift?: boolean } = {}) =>
    rollKeyAction({ key, ctrlKey: !!m.ctrl, metaKey: !!m.meta, altKey: !!m.alt, shiftKey: !!m.shift });

  it('maps keys to actions and leaves the rest alone', () => {
    expect(k('a', { ctrl: true })).toEqual({ do: 'selectAll' });
    expect(k('A', { meta: true, shift: true })).toEqual({ do: 'selectAll' });
    expect(k('c', { ctrl: true })).toEqual({ do: 'copy' });
    expect(k('x', { meta: true })).toEqual({ do: 'cut' });
    expect(k('v', { ctrl: true })).toEqual({ do: 'paste' });
    expect(k('d', { ctrl: true })).toEqual({ do: 'duplicate' });
    expect(k('Escape')).toEqual({ do: 'selectNone' });
    expect(k('Delete')).toEqual({ do: 'delete' });
    expect(k('Backspace')).toEqual({ do: 'delete' });
    expect(k('ArrowLeft')).toEqual({ do: 'nudge', kind: 'time', dir: -1, fine: false });
    expect(k('ArrowRight', { alt: true })).toEqual({ do: 'nudge', kind: 'time', dir: 1, fine: true });
    expect(k('ArrowUp')).toEqual({ do: 'nudge', kind: 'pitch', dir: 1, octave: false });
    expect(k('ArrowDown', { shift: true })).toEqual({ do: 'nudge', kind: 'pitch', dir: -1, octave: true });
    expect(k('ArrowUp', { alt: true })).toEqual({ do: 'nudge', kind: 'velocity', dir: 1 });
    expect(k('ArrowDown', { alt: true })).toEqual({ do: 'nudge', kind: 'velocity', dir: -1 });
    expect(k('ArrowLeft', { ctrl: true })).toEqual({ do: 'nudge', kind: 'length', dir: -1 });
    expect(k('ArrowRight', { meta: true })).toEqual({ do: 'nudge', kind: 'length', dir: 1 });
    for (const none of [k('a'), k('z', { ctrl: true }), k('c', { ctrl: true, shift: true }), k('ArrowUp', { ctrl: true }), k('ArrowUp', { alt: true, shift: true }), k('ArrowLeft', { shift: true }), k('Delete', { ctrl: true }), k('Enter')])
      expect(none).toBeNull();
  });

  it('clamps nudges and reports the total reached', () => {
    const hi = note(0, 0, 125, 240, 300);
    const lo = note(0, 0, 60, 480, 960);
    const none = () => undefined;
    expect(nudgeEdits([hi, lo], 'pitch', { by: 12, rows: 1 }, 120, none)).toEqual({ edits: [{ kind: 'move', id: hi.id, dt: 0, dp: 2 }, { kind: 'move', id: lo.id, dt: 0, dp: 2 }], total: { by: 2, rows: 0 } });
    expect(nudgeEdits([hi, lo], 'time', { by: -1000, rows: 0 }, 120, none).total.by).toBe(-240);
    // the 60-tick note is already below the minimum: shortening stops once every note is as short as it can be
    expect(nudgeEdits([hi, lo], 'length', { by: -1000, rows: 0 }, 120, none)).toEqual({ edits: [{ kind: 'resize', id: hi.id, end: 360 }, { kind: 'resize', id: lo.id, end: 600 }], total: { by: -360, rows: 0 } });
    // velocities keep their difference and stay inside 1–127
    const loud = { ...hi, vel: 120 };
    const soft = { ...lo, vel: 3 };
    expect(nudgeEdits([loud, soft], 'velocity', { by: 20, rows: 0 }, 120, none)).toEqual({ edits: [{ kind: 'velocity', id: hi.id, vel: 127 }, { kind: 'velocity', id: lo.id, vel: 10 }], total: { by: 7, rows: 0 } });
    expect(nudgeEdits([loud, soft], 'velocity', { by: -20, rows: 0 }, 120, none).total.by).toBe(-2);
    expect(applyEdits(lo, [{ kind: 'move', id: lo.id, dt: 10, dp: -1 }, { kind: 'resize', id: lo.id, end: 2000 }, { kind: 'velocity', id: 'other', vel: 1 }])).toEqual({ ...lo, start: 490, pitch: 59, end: 2000 });
  });
});

describe('EditableRoll keyboard', () => {
  beforeAll(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    HTMLCanvasElement.prototype.getContext = (() => null) as never;
  });

  type EditFn = (edits: RollEdit[], label: string, merge?: RollMerge) => Iterable<string> | void;
  let roll: EditableRoll;
  let data: RollData;
  let original: RollNote[];
  let scroller: HTMLElement;
  let edit: ReturnType<typeof vi.fn<EditFn>>;
  let clock = 0;
  /** Steps the fake host keeps: the data before each, and the merge key it came with. */
  let history: { before: RollData; key?: string; label: string }[];

  /** A host that applies edits, keeps undo steps, and replaces its last one when told to. */
  const apply: EditFn = (edits, label, merge) => {
    if (merge?.replaces) {
      const last = history.pop()!;
      expect(last.key).toBe(merge.key);
      data = last.before;
    }
    history.push({ before: data, key: merge?.key, label });
    const gone = new Set(edits.flatMap((e) => (e.kind === 'delete' ? [e.id] : [])));
    const notes = data.notes.filter((n) => !gone.has(n.id)).map((n) => applyEdits(n, edits));
    const added: string[] = [];
    for (const e of edits) {
      if (e.kind !== 'add') continue;
      const { kind: _, ...n } = e;
      const id = `a${added.length}`;
      notes.push({ id, ...n });
      added.push(id);
    }
    data = { ...data, notes };
    roll.setData(data);
    return added;
  };
  const undo = () => {
    data = history.pop()!.before;
    roll.setData(data);
  };

  const make = (fn: EditFn = apply) => {
    edit = vi.fn<EditFn>(fn);
    roll = new EditableRoll({ edit });
    document.body.replaceChildren(roll.el);
    scroller = roll.el.querySelector('.mt-roll-scroll')!;
    Object.defineProperty(scroller, 'clientWidth', { value: 1000 });
    Object.defineProperty(scroller, 'clientHeight', { value: 600 });
    data = sample();
    original = data.notes;
    history = [];
    roll.setData(data);
    roll.focus();
  };
  beforeEach(() => {
    clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    make();
  });
  afterEach(() => vi.restoreAllMocks());

  /** Presses a key on the roll; true when the roll handled it (prevented the default). */
  const press = (key: string, mods: KeyboardEventInit = {}, at: EventTarget = scroller) =>
    !at.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...mods }));
  const byId = (id: string) => data.notes.find((n) => n.id === id)!;
  const [C4, E4, G4, KICK, SNARE, , BASS] = [0, 1, 2, 3, 4, 5, 6].map((i) => `n${i}`);
  const call = (i: number) => edit.mock.calls[i];

  it('moves by a grid step, or a tick with Alt, never before tick 0', () => {
    roll.select([E4]);
    expect(press('ArrowRight')).toBe(true);
    expect(call(0)).toEqual([[{ kind: 'move', id: E4, dt: 120, dp: 0 }], 'Move note later', { key: 'nudge-1', replaces: false }]);
    clock += 5000;
    press('ArrowLeft', { altKey: true });
    expect(call(1)).toEqual([[{ kind: 'move', id: E4, dt: -1, dp: 0 }], 'Move note earlier', { key: 'nudge-2', replaces: false }]);
    roll.select([C4]);
    expect(press('ArrowLeft')).toBe(true); // at tick 0: handled, nothing to send
    expect(edit).toHaveBeenCalledTimes(2);
  });

  it('moves a semitone, an octave with Shift, and drum hits between their lane\'s rows', () => {
    roll.select([C4]);
    for (const [key, shiftKey, dp] of [['ArrowUp', false, 1], ['ArrowDown', false, -1], ['ArrowUp', true, 12], ['ArrowDown', true, -12]] as const) {
      clock += 5000;
      edit.mockClear();
      const before = byId(C4).pitch;
      expect(press(key, { shiftKey })).toBe(true);
      expect(call(0)[0]).toEqual([{ kind: 'move', id: C4, dt: 0, dp }]);
      expect(byId(C4).pitch).toBe(before + dp);
    }
    // the drum lane has rows 38 and 36: piano notes move an octave, a kick goes up a row to 38
    clock += 5000;
    edit.mockClear();
    roll.select([KICK, C4]);
    press('ArrowUp', { shiftKey: true });
    expect(call(0)).toEqual([[{ kind: 'move', id: KICK, dt: 0, dp: 2 }, { kind: 'move', id: C4, dt: 0, dp: 12 }], 'Move 2 notes up', { key: expect.any(String), replaces: false }]);
    // the snare is on the top row already, and goes down to the kick's
    clock += 5000;
    edit.mockClear();
    roll.select([SNARE]);
    press('ArrowUp');
    expect(edit).not.toHaveBeenCalled();
    press('ArrowDown', { shiftKey: true });
    expect(call(0)[0]).toEqual([{ kind: 'move', id: SNARE, dt: 0, dp: -2 }]);
  });

  it('resizes the end by a grid step with Ctrl+Left/Right, never below a step', () => {
    roll.select([C4]);
    press('ArrowRight', { ctrlKey: true });
    expect(call(0)).toEqual([[{ kind: 'resize', id: C4, end: 600 }], 'Resize note', { key: 'nudge-1', replaces: false }]);
    clock += 5000;
    for (let i = 0; i < 6; i++) {
      clock += 100;
      expect(press('ArrowLeft', { metaKey: true })).toBe(true);
    }
    // 600 back to 120 is four steps; the last two presses change nothing
    expect(edit).toHaveBeenCalledTimes(5);
    expect(byId(C4).end).toBe(120);
    expect(call(4)).toEqual([[{ kind: 'resize', id: C4, end: 120 }], 'Resize note', { key: 'nudge-2', replaces: true }]);
    expect(history).toHaveLength(2);
    roll.select([KICK]);
    press('ArrowLeft', { ctrlKey: true });
    expect(edit).toHaveBeenCalledTimes(5);
  });

  it('merges a quick run of nudges into one step restated from the original notes', () => {
    roll.select([C4, E4]);
    press('ArrowRight');
    clock += 400;
    press('ArrowRight');
    clock += 400;
    press('ArrowRight');
    expect(edit).toHaveBeenCalledTimes(3);
    const merges = edit.mock.calls.map((c) => c[2]);
    expect(merges).toEqual([{ key: 'nudge-1', replaces: false }, { key: 'nudge-1', replaces: true }, { key: 'nudge-1', replaces: true }]);
    expect(call(2)[0]).toEqual([{ kind: 'move', id: C4, dt: 360, dp: 0 }, { kind: 'move', id: E4, dt: 360, dp: 0 }]);
    // applied to the notes before the run, the last step's edits give the whole move
    const moved = original.map((n) => applyEdits(n, call(2)[0]));
    expect(moved).toEqual(data.notes);
    expect(byId(C4).start).toBe(360);
    expect(byId(E4).start).toBe(840);
    expect(history).toHaveLength(1);
    expect([...roll.selectedIds]).toEqual([C4, E4]);
    undo();
    expect(data.notes).toEqual(original);
  });

  it('starts a new step after a pause, another kind, an undo, or another change', () => {
    roll.select([C4]);
    press('ArrowRight');
    clock += 1500;
    press('ArrowRight');
    expect(call(1)).toEqual([[{ kind: 'move', id: C4, dt: 120, dp: 0 }], 'Move note later', { key: 'nudge-2', replaces: false }]);
    clock += 100;
    press('ArrowUp');
    clock += 100;
    press('ArrowRight');
    expect(edit.mock.calls.map((c) => c[2]?.replaces)).toEqual([false, false, false, false]);
    // undo, then a nudge: relative to the notes as they are now
    clock += 100;
    undo();
    press('ArrowRight');
    expect(call(4)[2]).toEqual({ key: 'nudge-5', replaces: false });
    // the host changes another note in between
    clock += 100;
    data = { ...data, notes: data.notes.map((n) => (n.id === BASS ? { ...n, vel: 1 } : n)) };
    roll.setData(data);
    press('ArrowRight');
    expect(call(5)[2]).toEqual({ key: 'nudge-6', replaces: false });
    // a mouse-style edit through the roll breaks the run too
    clock += 100;
    roll.deleteSelected();
    roll.select([E4]);
    press('ArrowRight');
    expect(call(7)[2]).toEqual({ key: 'nudge-7', replaces: false });
    expect(history).toHaveLength(7);
  });

  it('deletes the selection with Delete and Backspace', () => {
    roll.select([C4, E4]);
    expect(press('Delete')).toBe(true);
    expect(call(0)).toEqual([[{ kind: 'delete', id: C4 }, { kind: 'delete', id: E4 }], 'Delete 2 notes']);
    roll.select([G4]);
    expect(press('Backspace')).toBe(true);
    expect(call(1)).toEqual([[{ kind: 'delete', id: G4 }], 'Delete note']);
  });

  it('copies and pastes at the playhead on the grid, selecting the pasted notes', () => {
    roll.select([E4, KICK]);
    expect(press('c', { ctrlKey: true })).toBe(true);
    expect(edit).not.toHaveBeenCalled();
    roll.playhead = 1000;
    expect(press('v', { ctrlKey: true })).toBe(true);
    expect(call(0)).toEqual([[
      { kind: 'add', track: 0, ch: 0, pitch: 64, vel: 90, start: 1440, end: 1920 },
      { kind: 'add', track: 1, ch: 9, pitch: 36, vel: 100, start: 960, end: 1080 },
    ], 'Paste 2 notes']);
    expect([...roll.selectedIds]).toEqual(['a0', 'a1']);
  });

  it('cuts as one edit, and pastes what it cut', () => {
    roll.select([C4, G4]);
    expect(press('x', { metaKey: true })).toBe(true);
    expect(edit).toHaveBeenCalledTimes(1);
    expect(call(0)).toEqual([[{ kind: 'delete', id: C4 }, { kind: 'delete', id: G4 }], 'Cut 2 notes']);
    expect(roll.selectedIds.size).toBe(0);
    press('v', { ctrlKey: true });
    expect(call(1)[0]).toEqual([
      { kind: 'add', track: 0, ch: 0, pitch: 60, vel: 100, start: 0, end: 480 },
      { kind: 'add', track: 0, ch: 0, pitch: 67, vel: 80, start: 960, end: 1920 },
    ]);
    expect(call(1)[1]).toBe('Paste 2 notes');
  });

  it('duplicates the selection right after its end, on the grid', () => {
    roll.select([C4, E4]);
    press('c', { ctrlKey: true });
    expect(press('d', { ctrlKey: true })).toBe(true);
    expect(call(0)).toEqual([[
      { kind: 'add', track: 0, ch: 0, pitch: 60, vel: 100, start: 960, end: 1440 },
      { kind: 'add', track: 0, ch: 0, pitch: 64, vel: 90, start: 1440, end: 1920 },
    ], 'Duplicate 2 notes']);
    expect([...roll.selectedIds]).toEqual(['a0', 'a1']);
    // the kick ends at 120: on a quarter grid its copy starts at the next beat
    roll.grid = '1/4';
    roll.select([KICK]);
    press('d', { ctrlKey: true });
    expect(call(1)[0]).toEqual([{ kind: 'add', track: 1, ch: 9, pitch: 36, vel: 100, start: 480, end: 600 }]);
    // duplicating leaves the clipboard alone
    roll.playhead = 0;
    press('v', { ctrlKey: true });
    expect(call(2)[0]).toHaveLength(2);
  });

  it('leaves keys that need a selection or a clipboard to the page', () => {
    for (const [key, mods] of [['ArrowLeft', {}], ['ArrowUp', { shiftKey: true }], ['ArrowRight', { ctrlKey: true }], ['Delete', {}], ['Backspace', {}], ['c', { ctrlKey: true }], ['x', { ctrlKey: true }], ['d', { ctrlKey: true }], ['v', { ctrlKey: true }], ['Escape', {}], ['q', {}]] as const)
      expect(press(key, mods), key).toBe(false);
    expect(edit).not.toHaveBeenCalled();
    roll.select([C4]);
    expect(press('Escape')).toBe(true);
    expect(roll.selectedIds.size).toBe(0);
    expect(press('a', { ctrlKey: true })).toBe(true);
    expect(roll.selectedIds.size).toBe(original.length);
  });

  it('ignores keys while focus is in the toolbar', () => {
    roll.select([C4]);
    const gridSel = roll.el.querySelector('select')!;
    gridSel.focus();
    expect(roll.focused).toBe(false);
    for (const key of ['ArrowRight', 'ArrowUp', 'Delete', 'Backspace']) expect(press(key, {}, gridSel)).toBe(false);
    expect(press('a', { ctrlKey: true }, gridSel)).toBe(false);
    expect(edit).not.toHaveBeenCalled();
    expect([...roll.selectedIds]).toEqual([C4]);
  });

  it('Alt+Up/Down change the velocity of the selection as one undo step, and the status line follows', () => {
    roll.select([C4]);
    const status = roll.el.querySelector('.mt-roll-status')!;
    const before = byId(C4).vel;
    expect(status.textContent).toContain(`velocity ${before}`);
    for (let i = 0; i < 3; i++) {
      expect(press('ArrowUp', { altKey: true })).toBe(true);
      clock += 100;
    }
    expect(byId(C4).vel).toBe(before + 3);
    expect(history).toHaveLength(1);
    expect(history[0].label).toBe('Change velocity of note');
    // same id, new velocity: the status line restates it
    expect(status.textContent).toContain(`velocity ${before + 3}`);
    undo();
    expect(byId(C4).vel).toBe(before);
    expect(status.textContent).toContain(`velocity ${before}`);
  });

  it('restates the status line after a nudge that keeps the note id', () => {
    roll.select([C4]);
    const status = roll.el.querySelector('.mt-roll-status')!;
    const was = status.textContent;
    press('ArrowUp');
    expect(status.textContent).not.toBe(was);
    expect(status.textContent).toContain('C#4');
  });
});
