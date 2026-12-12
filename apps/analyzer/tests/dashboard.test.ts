// @vitest-environment jsdom
/** Dashboard mechanics (proposal §10): the layout logic, persistence, and every card at its size limits (§7, §16). */
import { beforeAll, describe, expect, test } from 'vitest';
import { emptySnapshot, fileToInputs, type Snapshot } from '../src/engine';
import { CARDS } from '../src/ui/cards';
import type { CardEnv } from '../src/ui/cards/card';
import { Dashboard } from '../src/ui/dashboard';
import {
  addCard,
  arrange,
  clampPlacement,
  collides,
  COLUMNS,
  defaultLayout,
  findCard,
  firstFreeSpot,
  initialSize,
  LAYOUT_VERSION,
  LayoutError,
  missingCards,
  moveBy,
  moveTo,
  parseLayout,
  removeCard,
  resizeBy,
  resizeTo,
  setView,
  startingLayout,
  STARTING,
  type CardPlacement,
  type Catalog,
  type Layout,
} from '../src/ui/layout';
import { Library } from '../src/ui/library';
import { DASHBOARD_SCHEMA_VERSION, DashboardSaver, loadDashboard, persistDashboard, saveDashboard, serialiseDashboard, type KeyValue } from '../src/ui/store';
import { smf, type N } from '../../../tests/fixtures/build';
import { stream } from './helpers';

const ids = (l: Layout) => l.cards.map((c) => c.id).sort();
/** The ★ cards (proposal §7) and the cards that start in the library. */
const STAR = ['chord', 'groove', 'key', 'notes', 'repeats', 'tempo', 'timing'];
const EXTRA = ['progression', 'velocity', 'describe', 'activity', 'markers'];
const at = (l: Layout, id: string) => {
  const p = findCard(l, id)!;
  return [p.x, p.y, p.w, p.h];
};

/** No two cards overlap, every card is inside the grid and its limits, and nothing can float up (compacted). */
function expectValid(l: Layout, cat: Catalog = CARDS) {
  for (const [i, a] of l.cards.entries()) {
    const spec = cat[a.id];
    expect(a.x).toBeGreaterThanOrEqual(0);
    expect(a.x + a.w).toBeLessThanOrEqual(COLUMNS);
    expect(a.w).toBeGreaterThanOrEqual(spec.min.w);
    expect(a.w).toBeLessThanOrEqual(spec.max.w);
    expect(a.h).toBeGreaterThanOrEqual(spec.min.h);
    expect(a.h).toBeLessThanOrEqual(spec.max.h);
    for (const b of l.cards.slice(i + 1)) expect(collides(a, b), `${a.id} overlaps ${b.id}`).toBe(false);
    if (a.y > 0) expect(l.cards.some((b) => b !== a && collides({ ...a, y: a.y - 1 }, b)), `${a.id} could float up`).toBe(true);
  }
}

/** Synthetic cards, so the logic is tested apart from today's card sizes. */
const spec = (id: string, min: [number, number], max: [number, number]) => ({ id, title: id.toUpperCase(), min: { w: min[0], h: min[1] }, max: { w: max[0], h: max[1] }, views: [] });
const CAT: Catalog = { a: spec('a', [2, 2], [12, 8]), b: spec('b', [2, 2], [12, 8]), c: spec('c', [2, 2], [12, 8]), d: spec('d', [3, 3], [4, 4]) };
const lay = (...cards: [string, number, number, number, number][]): Layout => ({ version: 1, cards: cards.map(([id, x, y, w, h]) => ({ id, x, y, w, h, views: {} })) });

describe('layout logic', () => {
  test('the ★ layout holds the seven ★ cards, valid; the others wait in the library', () => {
    const l = defaultLayout();
    expect(ids(l)).toEqual(STAR);
    expectValid(l);
    expect(at(l, 'tempo')).toEqual([0, 0, 4, 4]);
    expect(missingCards(l).map((c) => c.id)).toEqual(EXTRA);
  });

  test('clamping keeps each card inside its own min and max and inside the grid', () => {
    for (const mod of Object.values(CARDS)) {
      const small = clampPlacement({ id: mod.id, x: -3, y: -2, w: 1, h: 1, views: {} }, mod);
      expect([small.x, small.y, small.w, small.h]).toEqual([0, 0, mod.min.w, mod.min.h]);
      const big = clampPlacement({ id: mod.id, x: 11, y: 3.4, w: 99, h: 99, views: {} }, mod);
      expect([big.w, big.h]).toEqual([Math.min(mod.max.w, COLUMNS), mod.max.h]);
      expect(big.x + big.w).toBe(COLUMNS);
      expect(big.y).toBe(3);
    }
  });

  test('arrange pushes overlapping cards down and compacts gaps upward', () => {
    const l = arrange(lay(['a', 0, 0, 4, 2], ['b', 2, 1, 4, 2], ['c', 8, 5, 2, 2]).cards);
    expect(l.find((c) => c.id === 'b')).toMatchObject({ x: 2, y: 2 });
    expect(l.find((c) => c.id === 'c')).toMatchObject({ x: 8, y: 0 });
  });

  test('moving a card onto another pushes that one down, and the ones under it', () => {
    const base = lay(['a', 0, 0, 4, 2], ['b', 4, 0, 4, 2], ['c', 4, 2, 4, 3]);
    const l = moveTo(base, 'a', 4, 0, CAT);
    expect(at(l, 'a')).toEqual([4, 0, 4, 2]);
    expect(at(l, 'b')).toEqual([4, 2, 4, 2]);
    expect(at(l, 'c')).toEqual([4, 4, 4, 3]);
    expectValid(l, CAT);
  });

  test('moving a card down past the one below swaps them; the gap it leaves closes', () => {
    const base = lay(['a', 0, 0, 6, 2], ['b', 0, 2, 6, 3]);
    const l = moveTo(base, 'a', 0, 3, CAT);
    expect(at(l, 'b')).toEqual([0, 0, 6, 3]);
    expect(at(l, 'a')).toEqual([0, 3, 6, 2]);
    // Into empty space below everything: it floats back up against what is above.
    expect(at(moveTo(lay(['a', 0, 0, 6, 2]), 'a', 0, 9, CAT), 'a')).toEqual([0, 0, 6, 2]);
  });

  test('arrow-key moves step by one column and pass the neighbour vertically', () => {
    const base = lay(['a', 0, 0, 6, 2], ['b', 0, 2, 6, 3]);
    let r = moveBy(base, 'a', 1, 0, CAT);
    expect(r.changed).toBe(true);
    expect(at(r.layout, 'a')).toEqual([1, 0, 6, 2]);
    r = moveBy(base, 'a', 0, 1, CAT);
    expect(r.changed).toBe(true);
    expect(at(r.layout, 'a')).toEqual([0, 3, 6, 2]);
    r = moveBy(r.layout, 'a', 0, -1, CAT);
    expect(at(r.layout, 'a')).toEqual([0, 0, 6, 2]);
    // At the edges nothing changes.
    expect(moveBy(base, 'a', -1, 0, CAT).changed).toBe(false);
    expect(moveBy(base, 'a', 0, -1, CAT).changed).toBe(false);
    expect(moveBy(base, 'b', 0, 1, CAT).changed).toBe(false);
    expect(moveBy(lay(['a', 6, 0, 6, 2]), 'a', 1, 0, CAT).changed).toBe(false);
  });

  test('every card of the ★ layout can be moved by keyboard without breaking the layout', () => {
    for (const id of Object.keys(CARDS))
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) expectValid(moveBy(defaultLayout(), id, dx, dy).layout);
  });

  test('resizing clamps to the card’s limits and pushes the neighbours', () => {
    const base = lay(['d', 0, 0, 3, 3], ['a', 3, 0, 4, 2]);
    let l = resizeTo(base, 'd', 9, 9, CAT);
    expect(at(l, 'd')).toEqual([0, 0, 4, 4]);
    expect(at(l, 'a')).toEqual([3, 4, 4, 2]);
    expectValid(l, CAT);
    l = resizeTo(base, 'd', 1, 1, CAT);
    expect(at(l, 'd')).toEqual([0, 0, 3, 3]);
    // The width stops at the right edge rather than moving the card.
    l = resizeTo(lay(['a', 8, 0, 4, 2]), 'a', 8, 2, CAT);
    expect(at(l, 'a')).toEqual([8, 0, 4, 2]);
    const r = resizeBy(base, 'd', 1, 0, CAT);
    expect(r.changed).toBe(true);
    expect(resizeBy(r.layout, 'd', 1, 0, CAT).changed).toBe(false);
    expect(resizeBy(base, 'd', -1, 0, CAT).changed).toBe(false);
  });

  test('real cards resize between their own min and max', () => {
    for (const mod of Object.values(CARDS)) {
      const base = addCard(defaultLayout(), mod.id);
      const big = resizeTo(base, mod.id, 99, 99);
      const p = findCard(big, mod.id)!;
      expect(p.h).toBe(mod.max.h);
      expect(p.w).toBeLessThanOrEqual(mod.max.w);
      expectValid(big);
      const small = findCard(resizeTo(base, mod.id, 1, 1), mod.id)!;
      expect([small.w, small.h]).toEqual([mod.min.w, mod.min.h]);
    }
  });

  test('a card is added at the first free spot, or where it is dropped', () => {
    expect(firstFreeSpot(lay(['a', 0, 0, 4, 2], ['b', 8, 0, 4, 4]).cards, 4, 2)).toEqual({ x: 4, y: 0 });
    expect(firstFreeSpot(lay(['a', 0, 0, 12, 2]).cards, 3, 3)).toEqual({ x: 0, y: 2 });
    const live = startingLayout('live');
    const l = addCard(live, 'timing');
    expect(at(l, 'timing')).toEqual([0, 4, ...Object.values(initialSize('timing'))]);
    expect(findCard(l, 'timing')!.views).toEqual({ unit: 'ms' });
    expectValid(l);
    const dropped = addCard(live, 'notes', { x: 4, y: 0 });
    expect(at(dropped, 'notes').slice(0, 2)).toEqual([4, 0]);
    expect(at(dropped, 'key').slice(0, 2)).toEqual([4, 5]);
    expectValid(dropped);
    expect(addCard(l, 'timing')).toBe(l); // already on
    expect(addCard(l, 'nope')).toBe(l);
  });

  test('removing a card returns it to the library and closes the gap', () => {
    const l = removeCard(defaultLayout(), 'notes');
    expect(missingCards(l).map((c) => c.id)).toEqual(['notes', ...EXTRA]);
    expect(at(l, 'groove')[1]).toBe(9); // timing stays above groove's columns 4-6
    expectValid(l);
    const back = addCard(l, 'notes');
    expect(ids(back)).toEqual(STAR);
    expectValid(back);
  });

  test('starting layouts hold the cards they promise and keep chosen views', () => {
    const cards: Record<string, string[]> = {
      groove: ['groove', 'repeats', 'tempo', 'timing', 'velocity'],
      harmony: ['chord', 'key', 'notes', 'progression'],
      live: ['chord', 'key', 'tempo'],
      reset: STAR,
    };
    for (const s of STARTING) {
      const l = startingLayout(s.id);
      expect(ids(l), s.id).toEqual(cards[s.id]);
      expectValid(l);
    }
    expect(startingLayout('reset')).toEqual(defaultLayout());
    const current = setView(defaultLayout(), 'key', 'mode', 'mm');
    expect(findCard(startingLayout('harmony', current), 'key')!.views).toEqual({ mode: 'mm' });
    expect(findCard(startingLayout('harmony'), 'key')!.views).toEqual({ mode: 'modes' });
  });

  test('views accept only their own options', () => {
    const l = defaultLayout();
    expect(setView(l, 'chord', 'show', 'numerals').cards.find((c) => c.id === 'chord')!.views.show).toBe('numerals');
    expect(setView(l, 'chord', 'show', 'nonsense')).toBe(l);
    expect(setView(l, 'chord', 'nonsense', 'both')).toBe(l);
  });

  test('parsing refuses another version, drops unknown cards and brings the rest inside the limits', () => {
    expect(() => parseLayout({ version: 2, cards: [] })).toThrow(LayoutError);
    expect(() => parseLayout(null)).toThrow(LayoutError);
    const l = parseLayout({
      version: LAYOUT_VERSION,
      cards: [
        { id: 'tempo', x: 0, y: 0, w: 40, h: 1, views: { spark: 'jitter' } },
        { id: 'bogus', x: 0, y: 0, w: 4, h: 4 },
        { id: 'tempo', x: 5, y: 5, w: 4, h: 4 },
        { id: 'key', x: 0, y: 0, w: 4, h: 4, views: { mode: 'bogus' } },
      ],
    });
    expect(ids(l)).toEqual(['key', 'tempo']);
    expect(findCard(l, 'tempo')).toMatchObject({ w: 6, h: 3, views: { spark: 'jitter' } });
    expect(findCard(l, 'key')!.views).toEqual({ mode: 'modes' });
    expectValid(l);
    expect(parseLayout(JSON.parse(JSON.stringify(defaultLayout())))).toEqual(defaultLayout());
  });

  test('a stored card far below the grid lands on the stack at once', () => {
    const t0 = performance.now();
    const l = parseLayout({ version: LAYOUT_VERSION, cards: [{ id: 'tempo', x: 0, y: 0, w: 4, h: 4 }, { id: 'key', x: 0, y: 1e9, w: 4, h: 4 }, { id: 'chord', x: 8, y: 1e12, w: 4, h: 4 }] });
    expect(performance.now() - t0).toBeLessThan(200);
    expect(at(l, 'key')).toEqual([0, 4, 4, 4]);
    expect(at(l, 'chord')).toEqual([8, 0, 4, 4]);
    expect(at(moveTo(l, 'key', 0, 1e9), 'key')).toEqual([0, 4, 4, 4]);
  });
});

class MemoryStore implements KeyValue {
  map = new Map<string, string>();
  async get(k: string) {
    return this.map.get(k);
  }
  async put(k: string, v: string) {
    this.map.set(k, v);
  }
}

describe('browser storage', () => {
  test('save and restore round trip, with saved layouts and view options', async () => {
    const kv = new MemoryStore();
    const layout = setView(moveBy(removeCard(defaultLayout(), 'repeats'), 'tempo', 1, 0).layout, 'groove', 'show', 'timing');
    const state = { layout, saved: [{ name: 'Gig', layout: startingLayout('live') }] };
    await saveDashboard(state, kv);
    expect(JSON.parse(kv.map.get('dashboard')!).schemaVersion).toBe(DASHBOARD_SCHEMA_VERSION);
    const back = await loadDashboard(kv);
    expect(back.notice).toBeUndefined();
    expect(back.state).toEqual(state);
  });

  test('nothing stored: no state and no notice', async () => {
    expect(await loadDashboard(new MemoryStore())).toEqual({ state: null });
  });

  test('a record of another version is not loaded, with a notice', async () => {
    const kv = new MemoryStore();
    kv.map.set('dashboard', JSON.stringify({ schemaVersion: 2, layout: defaultLayout(), saved: [] }));
    const r = await loadDashboard(kv);
    expect(r.state).toBeNull();
    expect(r.notice).toMatch(/storage version 2; this Analyzer reads version 1 only, so it was not loaded/);
    kv.map.set('dashboard', JSON.stringify({ schemaVersion: 1, layout: { version: 9, cards: [] }, saved: [] }));
    expect((await loadDashboard(kv)).notice).toMatch(/layout version 9/);
    kv.map.set('dashboard', '{oops');
    expect((await loadDashboard(kv)).notice).toMatch(/could not be read/);
  });

  test('storage that is unavailable gives a notice instead of failing', async () => {
    const r = await loadDashboard({ get: () => Promise.reject(new Error('private')), put: () => Promise.resolve() });
    expect(r.state).toBeNull();
    expect(r.notice).toMatch(/unavailable/);
  });
});

/** A promise resolved from outside, to hold a storage call open. */
function deferred<T = void>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

describe('saving', () => {
  test('one write at a time; changes meanwhile collapse into one write of the latest', async () => {
    const gates: ReturnType<typeof deferred<void>>[] = [];
    const written: string[] = [];
    const kv: KeyValue = {
      get: async () => undefined,
      put: async (_k, v) => {
        const g = deferred<void>();
        gates.push(g);
        await g.promise;
        written.push(v);
      },
    };
    const saver = new DashboardSaver(kv);
    let layout = defaultLayout();
    for (let i = 0; i < 6; i++) {
      layout = moveBy(layout, 'tempo', i % 2 ? -1 : 1, 0).layout;
      saver.save({ layout, saved: [] });
    }
    expect(gates).toHaveLength(1);
    gates[0].resolve();
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(gates).toHaveLength(2);
    gates[1].resolve();
    await saver.idle();
    expect(saver.writes).toBe(2);
    expect(written.at(-1)).toBe(serialiseDashboard({ layout, saved: [] }));
  });

  test('after a delete, the queued change is dropped and only the write in flight finishes', async () => {
    const gates: ReturnType<typeof deferred<void>>[] = [];
    const kv: KeyValue = {
      get: async () => undefined,
      put: async () => {
        const g = deferred<void>();
        gates.push(g);
        await g.promise;
      },
    };
    const saver = new DashboardSaver(kv);
    saver.save({ layout: defaultLayout(), saved: [] });
    saver.save({ layout: moveBy(defaultLayout(), 'tempo', 1, 0).layout, saved: [] });
    const done = saver.discard();
    gates[0].resolve();
    await done;
    expect(saver.writes).toBe(1);
    expect(gates).toHaveLength(1);
  });

  test('leaving the page writes the latest change at once, and the busy flag follows the writes', async () => {
    const gates: { resolve: () => void; promise: Promise<void> }[] = [];
    const written: string[] = [];
    const kv: KeyValue = {
      get: async () => undefined,
      put: async (_k, v) => {
        written.push(v); // the transaction starts here; it commits whatever the page does next
        const g = deferred<void>();
        gates.push(g);
        await g.promise;
      },
    };
    const busy: boolean[] = [];
    const saver = new DashboardSaver(kv, undefined, (b) => busy.push(b));
    const first = moveBy(defaultLayout(), 'tempo', 1, 0).layout;
    const last = moveBy(first, 'tempo', 1, 0).layout;
    saver.save({ layout: first, saved: [] });
    saver.save({ layout: last, saved: [] });
    expect(written).toHaveLength(1); // the second change waits behind the write in flight
    saver.flushNow(); // pagehide
    expect(written).toHaveLength(2);
    expect(written[1]).toBe(serialiseDashboard({ layout: last, saved: [] }));
    for (const g of gates) g.resolve();
    await saver.idle();
    expect(saver.writes).toBe(2);
    expect(busy).toEqual([true, false]);
    saver.flushNow(); // nothing left: no extra write
    expect(written).toHaveLength(2);
  });

  test('a change made while the stored dashboard loads is kept, with the stored saved layouts', async () => {
    const kv = new MemoryStore();
    await saveDashboard({ layout: startingLayout('live'), saved: [{ name: 'Gig', layout: startingLayout('groove') }] }, kv);
    const gate = deferred();
    const slow: KeyValue = { get: async (k) => (await gate.promise, kv.get(k)), put: (k, v) => kv.put(k, v) };
    const dash = new Dashboard();
    const pending = persistDashboard(dash, slow);
    dash.remove('notes', false);
    gate.resolve();
    const { saver, notice } = await pending;
    await saver.idle();
    expect(notice).toBeUndefined();
    expect(ids(dash.layout)).not.toContain('notes');
    expect(ids(dash.layout)).toHaveLength(6);
    expect(dash.saved.map((s) => s.name)).toEqual(['Gig']);
    expect((await loadDashboard(kv)).state).toEqual(dash.state());
    // Without such a change the stored dashboard is restored, and later changes are saved.
    const again = new Dashboard();
    await (await persistDashboard(again, kv)).saver.idle();
    expect(again.state()).toEqual(dash.state());
  });
});

describe('dragging with the pointer', () => {
  const Pointer = (globalThis.PointerEvent ?? MouseEvent) as typeof MouseEvent;
  const pointer = (type: string, x: number, y: number) => new Pointer(type, { bubbles: true, clientX: x, clientY: y, button: 0 });

  function setup() {
    const dash = new Dashboard();
    const scroller = document.createElement('div');
    scroller.append(dash.el);
    document.body.replaceChildren(scroller, dash.live);
    // jsdom has no layout: a 1200 × 800 grid, so a column is 100 px and a row 52 px.
    dash.el.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1200, bottom: 800, width: 1200, height: 800, x: 0, y: 0, toJSON: () => ({}) });
    const changes: Layout[] = [];
    dash.onChange = (s) => changes.push(s.layout);
    const head = dash.el.querySelector<HTMLElement>('#card-tempo .card-head')!;
    const frame = dash.el.querySelector<HTMLElement>('#card-tempo')!;
    head.dispatchEvent(pointer('pointerdown', 50, 10));
    head.dispatchEvent(pointer('pointermove', 450, 10));
    return { dash, head, frame, changes };
  }

  test('a drag previews the move and commits it on release', () => {
    const { dash, head, frame, changes } = setup();
    expect(frame.dataset.x).toBe('4');
    expect(frame.classList.contains('dragging')).toBe(true);
    head.dispatchEvent(pointer('pointerup', 450, 10));
    expect(at(dash.layout, 'tempo').slice(0, 2)).toEqual([4, 0]);
    expect(changes).toHaveLength(1);
    expect(frame.classList.contains('dragging')).toBe(false);
  });

  test('Escape reverts the drag and does not reach the shared keys', () => {
    const { dash, head, frame, changes } = setup();
    const before = defaultLayout();
    const shared: string[] = [];
    const onKey = (e: KeyboardEvent) => shared.push(e.key);
    document.addEventListener('keydown', onKey);
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    document.removeEventListener('keydown', onKey);
    expect(shared).toEqual([]);
    expect(dash.layout).toEqual(before);
    expect(frame.dataset.x).toBe('0');
    expect(frame.classList.contains('dragging')).toBe(false);
    expect(changes).toHaveLength(0);
    // The press is over: later moves and the release do nothing, and Escape reaches the app again.
    head.dispatchEvent(pointer('pointermove', 850, 10));
    head.dispatchEvent(pointer('pointerup', 850, 10));
    expect(frame.dataset.x).toBe('0');
    expect(changes).toHaveLength(0);
  });

  test('losing the pointer capture cancels like pointercancel', () => {
    const { dash, head, frame, changes } = setup();
    head.dispatchEvent(new Pointer('lostpointercapture', { bubbles: true }));
    expect(dash.layout).toEqual(defaultLayout());
    expect(frame.dataset.x).toBe('0');
    expect(frame.classList.contains('dragging')).toBe(false);
    expect(changes).toHaveLength(0);
  });
});

describe('dashboard and library in the DOM', () => {
  test('remove with ×, add back from the library, keyboard move and resize, all saved and announced', () => {
    const dash = new Dashboard();
    const lib = new Library(dash);
    document.body.replaceChildren(dash.el, lib.el, dash.live);
    const saves: Layout[] = [];
    dash.onChange = (s) => saves.push(s.layout);
    expect(lib.el.querySelectorAll('.lib-item')).toHaveLength(EXTRA.length);
    dash.el.querySelector<HTMLButtonElement>('[aria-label="Remove Key"]')!.click();
    expect(dash.el.querySelector('#card-key')).toBeNull();
    const item = lib.el.querySelector<HTMLButtonElement>('[data-add="key"]')!;
    expect(item.textContent).toContain('Which key and mode');
    item.click();
    expect(dash.el.querySelector('#card-key')).not.toBeNull();
    expect(document.activeElement?.id).toBe('card-key');
    const tempo = dash.el.querySelector<HTMLElement>('#card-tempo')!;
    tempo.focus();
    tempo.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(at(dash.layout, 'tempo').slice(0, 2)).toEqual([1, 0]);
    tempo.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', shiftKey: true, bubbles: true }));
    expect(at(dash.layout, 'tempo')[2]).toBe(3);
    expect(tempo.style.gridColumn).toBe('2 / span 3');
    expect(document.activeElement).toBe(tempo);
    // Arrows inside a card's own buttons do not move it.
    tempo.querySelector('button')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(at(dash.layout, 'tempo')[0]).toBe(1);
    expect(saves).toHaveLength(4);
    dash.applyStarting('harmony');
    expect(lib.el.querySelectorAll('.lib-item')).toHaveLength(Object.keys(CARDS).length - 4);
    dash.saveAs('Keys');
    dash.applyStarting('reset');
    dash.openSaved('Keys');
    expect(ids(dash.layout)).toEqual(['chord', 'key', 'notes', 'progression']);
    expect(lib.el.querySelector<HTMLSelectElement>('#saved-layouts')!.value).toBe('Keys');
    dash.deleteSaved('Keys');
    expect(dash.saved).toEqual([]);
  });

  test('the library lists any card in the catalog that is not on the dashboard', () => {
    const extra = { ...CARDS.key, id: 'extra', title: 'Extra', explain: 'A card only this test knows.' };
    const dash = new Dashboard(defaultLayout(), { ...CARDS, extra });
    const lib = new Library(dash);
    expect([...lib.el.querySelectorAll('.lib-item')].map((b) => b.getAttribute('data-add'))).toEqual([...EXTRA, 'extra']);
    // Every card of the catalog is offered, with its one-line question.
    for (const id of EXTRA) expect(lib.el.querySelector(`[data-add="${id}"]`)!.textContent).toContain(CARDS[id].explain);
  });
});

// ---------------------------------------------------------------- every card at its size limits (§7, §16)

/** The element that carries each card's answer once there is data. */
const MAIN: Record<string, string> = {
  tempo: '.big',
  key: '.big',
  chord: '.big',
  notes: 'svg.circle',
  timing: 'table.data',
  groove: '.strips',
  repeats: '.stats',
  progression: '.prog-track .prog-chord',
  velocity: '.vel-rows svg.velchart',
  describe: 'p.line',
  activity: '.act-ports',
  markers: '.mk-track .mk-pin',
};
/** With data, the session also has a marker (markers come from the app, not the snapshot). */
const envFor = (data: boolean, snap: Snapshot): CardEnv => ({
  portName: (p) => p,
  voiceName: (v) => v,
  highlight: new Set(),
  setHighlight: () => {},
  live: false,
  idle: 'Nothing playing yet.',
  setLink: () => {},
  markers: data ? [{ id: 1, bar: 3, beat: 1, t: 0, note: 'chorus', snapshot: snap }] : [],
  viewing: null,
  openMarker: () => {},
  nominalBpm: null,
  setNominalBpm: () => {},
});

/** 8 bars in C major with bass, chords, kick and hats: enough for every card to show its answer. */
function populated(): Snapshot {
  const n: N[] = [];
  const chords = [[60, 64, 67], [57, 60, 64], [53, 57, 60], [55, 59, 62]];
  for (let bar = 0; bar < 8; bar++) {
    const b = bar * 1920;
    const c = chords[bar % 4];
    for (const p of c) n.push({ ch: 1, p, on: b, len: 1800, v: 80 });
    for (let beat = 0; beat < 4; beat++) n.push({ ch: 0, p: c[0] - 24, on: b + beat * 480, len: 400, v: 96 });
    for (let i = 0; i < 8; i++) n.push({ ch: 9, p: i % 2 ? 42 : 36, on: b + i * 240, len: 60, v: i % 2 ? 70 : 100 });
  }
  return stream(fileToInputs(smf(n, { bpm: 100 }), { clock: true, port: 'file' }), { window: 'all' }).final;
}

describe('every card at its smallest and largest size, with and without data, in each view', () => {
  let full: Snapshot;
  beforeAll(() => {
    full = populated();
  });
  for (const mod of Object.values(CARDS))
    for (const size of ['min', 'max'] as const)
      test(`${mod.id} at ${size}`, () => {
        const w = Math.min(mod[size].w, COLUMNS);
        const variants: Record<string, string>[] = [Object.fromEntries(mod.views.map((g) => [g.id, g.initial]))];
        for (const g of mod.views) for (const [v] of g.options) variants.push({ ...variants[0], [g.id]: v });
        for (const views of variants)
          for (const data of [false, true]) {
            const p: CardPlacement = { id: mod.id, x: 0, y: 0, w, h: mod[size].h, views };
            const dash = new Dashboard({ version: 1, cards: [p] });
            const frame = dash.el.querySelector<HTMLElement>(`#card-${mod.id}`)!;
            expect(frame.style.gridColumn).toBe(`1 / span ${w}`);
            expect(frame.style.gridRow).toBe(`1 / span ${mod[size].h}`);
            const snap = data ? full : emptySnapshot(0, 'all');
            expect(() => dash.update(snap, envFor(data, snap))).not.toThrow();
            const label = `${mod.id} ${size} ${JSON.stringify(views)} ${data ? 'with data' : 'empty'}`;
            if (data) expect(frame.querySelector(MAIN[mod.id]), label).not.toBeNull();
            else expect(frame.querySelector(`${MAIN[mod.id]}, .waiting, .notes-main`), label).not.toBeNull();
            expect(frame.querySelector('h2')!.textContent).toBe(mod.title);
            for (const g of mod.views) expect(frame.querySelector(`[aria-label="${mod.title}: ${g.label}"] [aria-pressed="true"]`)!.getAttribute('data-value')).toBe(views[g.id]);
          }
      });
});
