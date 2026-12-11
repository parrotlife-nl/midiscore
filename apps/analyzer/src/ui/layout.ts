/**
 * Dashboard layout logic (proposal §10), free of the DOM: cards on a 12-column grid, kept inside each card's declared
 * size limits, never overlapping and compacted upward. A layout is plain data, so it can be stored and later go into
 * the project file unchanged.
 */
import type { CardModule } from './cards/card';
import { CARDS } from './cards';

export const COLUMNS = 12;
export const LAYOUT_VERSION = 1;

export interface CardPlacement {
  id: string;
  /** Column and row, 0-based. */
  x: number;
  y: number;
  /** Width in columns, height in rows. */
  w: number;
  h: number;
  /** Chosen option per view group. */
  views: Record<string, string>;
}

export interface Layout {
  version: typeof LAYOUT_VERSION;
  cards: CardPlacement[];
}

/** What the layout logic needs to know of a card; the whole card module fits. */
export type CardSpec = Pick<CardModule, 'id' | 'title' | 'min' | 'max' | 'views' | 'size'>;
export type Catalog = Readonly<Record<string, CardSpec>>;

type Spot = [id: string, x: number, y: number, w: number, h: number];

export type StartingId = 'groove' | 'harmony' | 'live' | 'reset';

export interface Starting {
  id: StartingId;
  label: string;
  explain: string;
  spots: Spot[];
}

/** The default ★ layout: three big readouts first, then the four question cards; the other cards wait in the library. */
const DEFAULT_SPOTS: Spot[] = [
  ['tempo', 0, 0, 4, 4],
  ['key', 4, 0, 4, 4],
  ['chord', 8, 0, 4, 4],
  ['notes', 0, 4, 4, 5],
  ['timing', 4, 4, 8, 5],
  ['groove', 0, 9, 6, 5],
  ['repeats', 6, 9, 6, 5],
];

export const STARTING: Starting[] = [
  {
    id: 'groove',
    label: 'Groove',
    explain: 'Timing and drum cards: tempo, in time?, the groove, what repeats and velocity.',
    spots: [
      ['tempo', 0, 0, 3, 4],
      ['timing', 3, 0, 9, 5],
      ['groove', 0, 5, 8, 6],
      ['repeats', 8, 5, 4, 6],
      ['velocity', 0, 11, 6, 4],
    ],
  },
  {
    id: 'harmony',
    label: 'Harmony',
    explain: 'Key, chords, the chord progression and which notes are played.',
    spots: [
      ['key', 0, 0, 4, 4],
      ['chord', 0, 4, 4, 4],
      ['notes', 4, 0, 8, 7],
      ['progression', 0, 8, 12, 3],
    ],
  },
  { id: 'live', label: 'Live', explain: 'Only the three big readouts: tempo, key and chord.', spots: [['tempo', 0, 0, 4, 4], ['key', 4, 0, 4, 4], ['chord', 8, 0, 4, 4]] },
  { id: 'reset', label: 'Reset', explain: 'Back to the default ★ layout.', spots: DEFAULT_SPOTS },
];

export class LayoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LayoutError';
  }
}

const initialViews = (spec: CardSpec): Record<string, string> => Object.fromEntries(spec.views.map((g) => [g.id, g.initial]));

/** A card's views with every group present and every value one of its options. */
function cleanViews(spec: CardSpec, views: unknown): Record<string, string> {
  const given = (views && typeof views === 'object' ? views : {}) as Record<string, unknown>;
  return Object.fromEntries(spec.views.map((g) => [g.id, g.options.some(([v]) => v === given[g.id]) ? (given[g.id] as string) : g.initial]));
}

const int = (n: number) => (Number.isFinite(n) ? Math.round(n) : 0);

/** Keep a placement inside the card's declared size limits and the grid. */
export function clampPlacement(p: CardPlacement, spec: CardSpec): CardPlacement {
  const w = Math.max(Math.min(spec.min.w, COLUMNS), Math.min(spec.max.w, int(p.w), COLUMNS));
  const hgt = Math.max(spec.min.h, Math.min(spec.max.h, int(p.h)));
  return { ...p, w, h: hgt, x: Math.max(0, Math.min(COLUMNS - w, int(p.x))), y: Math.max(0, int(p.y)) };
}

export const collides = (a: CardPlacement, b: CardPlacement) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * Remove overlaps and gaps. Cards are placed top to bottom; each is pushed below whatever it overlaps, then floats up
 * until it touches a card above. The moved card wins a tie with a card on the same row, unless it moves down: then
 * it goes after it, which is how a card swaps places with the one below.
 */
export function arrange(cards: CardPlacement[], moved?: { id: string; down: boolean }): CardPlacement[] {
  const order = [...cards].sort((a, b) => {
    if (a.y !== b.y) return a.y - b.y;
    if (moved && (a.id === moved.id || b.id === moved.id)) return (a.id === moved.id ? -1 : 1) * (moved.down ? -1 : 1);
    return a.x - b.x;
  });
  const placed: CardPlacement[] = [];
  for (const c of order) {
    // Floating up moves one row per step, so start no lower than the bottom of the stack (a stored y can be huge).
    const p = { ...c, views: { ...c.views }, y: Math.min(c.y, Math.max(0, ...placed.map((q) => q.y + q.h))) };
    for (let hit = placed.filter((q) => collides(p, q)); hit.length; hit = placed.filter((q) => collides(p, q))) p.y = Math.max(...hit.map((q) => q.y + q.h));
    while (p.y > 0 && !placed.some((q) => collides({ ...p, y: p.y - 1 }, q))) p.y--;
    placed.push(p);
  }
  return placed.sort((a, b) => a.y - b.y || a.x - b.x);
}

const fromSpots = (spots: Spot[], cat: Catalog, views: (id: string) => unknown = () => undefined): Layout => ({
  version: LAYOUT_VERSION,
  cards: arrange(
    spots.filter(([id]) => cat[id]).map(([id, x, y, w, h]) => clampPlacement({ id, x, y, w, h, views: cleanViews(cat[id], views(id)) }, cat[id])),
  ),
});

export const defaultLayout = (cat: Catalog = CARDS): Layout => fromSpots(DEFAULT_SPOTS, cat);

/** A starting layout; cards that stay on keep the view options chosen in `current`. */
export function startingLayout(id: StartingId, current?: Layout, cat: Catalog = CARDS): Layout {
  const start = STARTING.find((s) => s.id === id);
  if (!start) throw new LayoutError(`No starting layout "${id}".`);
  return fromSpots(start.spots, cat, (card) => current?.cards.find((c) => c.id === card)?.views);
}

/** The size a card gets when it is added: its size in the ★ layout, else the size it asks for, else its smallest. */
export function initialSize(id: string, cat: Catalog = CARDS): { w: number; h: number } {
  const spot = DEFAULT_SPOTS.find(([s]) => s === id);
  const spec = cat[id];
  if (!spec) throw new LayoutError(`No card "${id}".`);
  const p = clampPlacement({ id, x: 0, y: 0, w: spot?.[3] ?? spec.size?.w ?? spec.min.w, h: spot?.[4] ?? spec.size?.h ?? spec.min.h, views: {} }, spec);
  return { w: p.w, h: p.h };
}

/** Every card of the catalog that is not on the dashboard, in catalog order. */
export const missingCards = (layout: Layout, cat: Catalog = CARDS): CardSpec[] => Object.values(cat).filter((c) => !layout.cards.some((p) => p.id === c.id));

export const findCard = (layout: Layout, id: string) => layout.cards.find((c) => c.id === id);

function withCard(layout: Layout, id: string, change: (p: CardPlacement, spec: CardSpec) => CardPlacement, cat: Catalog): Layout {
  const old = findCard(layout, id);
  const spec = cat[id];
  if (!old || !spec) return layout;
  const next = clampPlacement(change(old, spec), spec);
  const cards = layout.cards.map((c) => (c.id === id ? next : c));
  return { version: LAYOUT_VERSION, cards: arrange(cards, { id, down: next.y > old.y }) };
}

/** Put a card at a grid cell; the others make room. */
export const moveTo = (layout: Layout, id: string, x: number, y: number, cat: Catalog = CARDS) => withCard(layout, id, (p) => ({ ...p, x, y }), cat);

/** Give a card a new size, keeping its top-left corner where the grid allows; the others make room. */
export const resizeTo = (layout: Layout, id: string, w: number, h: number, cat: Catalog = CARDS) =>
  withCard(layout, id, (p, spec) => ({ ...p, w: Math.max(spec.min.w, Math.min(int(w), COLUMNS - p.x)), h }), cat);

const samePlace = (a?: CardPlacement, b?: CardPlacement) => !!a && !!b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

/**
 * Move a card by whole cells (the arrow keys). A step up or down that compaction would undo is taken further, so the
 * card passes the card next to it instead of springing back.
 */
export function moveBy(layout: Layout, id: string, dx: number, dy: number, cat: Catalog = CARDS): { layout: Layout; changed: boolean } {
  const old = findCard(layout, id);
  if (!old) return { layout, changed: false };
  const rows = Math.max(0, ...layout.cards.map((c) => c.y + c.h));
  const steps = dy === 0 ? 1 : rows + 1;
  for (let s = 1; s <= steps; s++) {
    const next = moveTo(layout, id, old.x + dx * s, old.y + dy * s, cat);
    const p = findCard(next, id);
    if (!samePlace(p, old) && (dy === 0 || p!.y !== old.y)) return { layout: next, changed: true };
  }
  return { layout, changed: false };
}

/** Grow or shrink a card by whole cells (Shift + arrow keys). */
export function resizeBy(layout: Layout, id: string, dw: number, dh: number, cat: Catalog = CARDS): { layout: Layout; changed: boolean } {
  const old = findCard(layout, id);
  if (!old) return { layout, changed: false };
  const next = resizeTo(layout, id, old.w + dw, old.h + dh, cat);
  const p = findCard(next, id);
  return { layout: next, changed: !!p && (p.w !== old.w || p.h !== old.h) };
}

/** The top-most, then left-most cell where a w × h card fits without overlapping. */
export function firstFreeSpot(cards: CardPlacement[], w: number, h: number): { x: number; y: number } {
  for (let y = 0; ; y++)
    for (let x = 0; x + w <= COLUMNS; x++) {
      const probe = { id: '', x, y, w, h, views: {} };
      if (!cards.some((c) => collides(probe, c))) return { x, y };
    }
}

/** Add a card from the library: at a cell (dropped there), or at the first free spot. */
export function addCard(layout: Layout, id: string, at?: { x: number; y: number }, cat: Catalog = CARDS): Layout {
  const spec = cat[id];
  if (!spec || findCard(layout, id)) return layout;
  const size = initialSize(id, cat);
  const spot = at ?? firstFreeSpot(layout.cards, size.w, size.h);
  const card = clampPlacement({ id, ...spot, ...size, views: initialViews(spec) }, spec);
  return { version: LAYOUT_VERSION, cards: arrange([...layout.cards, card], { id, down: false }) };
}

/** Take a card off the dashboard (it returns to the library); the cards below move up. */
export const removeCard = (layout: Layout, id: string): Layout => ({ version: LAYOUT_VERSION, cards: arrange(layout.cards.filter((c) => c.id !== id)) });

export function setView(layout: Layout, id: string, group: string, value: string, cat: Catalog = CARDS): Layout {
  const spec = cat[id];
  if (!spec || !spec.views.some((g) => g.id === group && g.options.some(([v]) => v === value))) return layout;
  return { version: LAYOUT_VERSION, cards: layout.cards.map((c) => (c.id === id ? { ...c, views: { ...c.views, [group]: value } } : c)) };
}

/**
 * Read a layout from stored or opened data. A layout of another version is refused; cards this Analyzer does not
 * know are left out, and sizes and views are brought inside each card's limits.
 */
export function parseLayout(data: unknown, cat: Catalog = CARDS): Layout {
  const d = data as { version?: unknown; cards?: unknown } | null;
  if (!d || typeof d !== 'object') throw new LayoutError('Not a dashboard layout.');
  if (d.version !== LAYOUT_VERSION) throw new LayoutError(`Dashboard layout version ${JSON.stringify(d.version)}; this Analyzer reads version ${LAYOUT_VERSION} only.`);
  if (!Array.isArray(d.cards)) throw new LayoutError('Not a dashboard layout: no card list.');
  const seen = new Set<string>();
  const cards: CardPlacement[] = [];
  for (const raw of d.cards as Record<string, unknown>[]) {
    const id = raw && typeof raw.id === 'string' ? raw.id : '';
    const spec = cat[id];
    if (!spec || seen.has(id)) continue;
    seen.add(id);
    const num = (k: string) => (typeof raw[k] === 'number' ? (raw[k] as number) : 0);
    cards.push(clampPlacement({ id, x: num('x'), y: num('y'), w: num('w'), h: num('h'), views: cleanViews(spec, raw.views) }, spec));
  }
  return { version: LAYOUT_VERSION, cards: arrange(cards) };
}
