/**
 * The dashboard (proposal §10): cards on a 12-column CSS grid. Positions, sizes and view choices live in a plain
 * layout object, so moving, resizing and saving layouts (milestone 2) only change that object.
 */
import { h } from '@miditools/ui';
import type { Snapshot } from '../engine';
import type { CardBody, CardEnv, CardModule } from './cards/card';
import { CARDS } from './cards';

export const COLUMNS = 12;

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
  version: 1;
  cards: CardPlacement[];
}

const place = (id: string, x: number, y: number, w: number, hgt: number): CardPlacement => ({
  id,
  x,
  y,
  w,
  h: hgt,
  views: Object.fromEntries(CARDS[id].views.map((g) => [g.id, g.initial])),
});

/** Default layout ★: three big readouts first, then the four question cards. */
export function defaultLayout(): Layout {
  return {
    version: 1,
    cards: [
      place('tempo', 0, 0, 4, 4),
      place('key', 4, 0, 4, 4),
      place('chord', 8, 0, 4, 4),
      place('notes', 0, 4, 4, 5),
      place('timing', 4, 4, 8, 5),
      place('groove', 0, 9, 6, 5),
      place('repeats', 6, 9, 6, 5),
    ],
  };
}

/** Keep a placement inside the card's declared size limits and the grid. */
export function clampPlacement(p: CardPlacement, mod: CardModule): CardPlacement {
  const w = Math.max(mod.min.w, Math.min(mod.max.w, p.w, COLUMNS));
  const hgt = Math.max(mod.min.h, Math.min(mod.max.h, p.h));
  return { ...p, w, h: hgt, x: Math.max(0, Math.min(COLUMNS - w, p.x)), y: Math.max(0, p.y) };
}

interface Mounted {
  placement: CardPlacement;
  mod: CardModule;
  frame: HTMLElement;
  body: CardBody;
  viewButtons: Map<string, HTMLButtonElement[]>;
}

export class Dashboard {
  el = h('div', { id: 'dashboard', class: 'grid' });
  private mounted: Mounted[] = [];
  private last: Snapshot | null = null;
  private env: CardEnv | null = null;
  onLayoutChange: (layout: Layout) => void = () => {};

  constructor(public layout: Layout) {
    this.mount();
  }

  private mount() {
    this.el.replaceChildren();
    this.mounted = [];
    for (const raw of this.layout.cards) {
      const mod = CARDS[raw.id];
      if (!mod) continue;
      const placement = clampPlacement(raw, mod);
      const body = mod.create();
      const titleId = `card-${mod.id}-title`;
      const viewButtons = new Map<string, HTMLButtonElement[]>();
      const switches = mod.views.map((g) => {
        const btns = g.options.map(([value, label]) => {
          const b = h('button', { class: 'seg', 'aria-pressed': String(placement.views[g.id] === value), 'data-value': value }, label);
          b.addEventListener('click', () => this.setView(mod.id, g.id, value));
          return b;
        });
        viewButtons.set(g.id, btns);
        return h('div', { class: 'segs', role: 'group', 'aria-label': `${mod.title}: ${g.label}` }, ...btns);
      });
      const frame = h(
        'section',
        { class: 'card', id: `card-${mod.id}`, 'aria-labelledby': titleId, 'data-card': mod.id },
        h('header', { class: 'card-head' }, h('h2', { id: titleId, title: mod.explain }, mod.title), h('div', { class: 'views' }, ...switches)),
        body.el,
      );
      frame.style.gridColumn = `${placement.x + 1} / span ${placement.w}`;
      frame.style.gridRow = `${placement.y + 1} / span ${placement.h}`;
      this.el.append(frame);
      this.mounted.push({ placement, mod, frame, body, viewButtons });
    }
  }

  setView(cardId: string, group: string, value: string) {
    const m = this.mounted.find((x) => x.mod.id === cardId);
    if (!m) return;
    m.placement.views[group] = value;
    const raw = this.layout.cards.find((c) => c.id === cardId);
    if (raw) raw.views[group] = value;
    for (const b of m.viewButtons.get(group) ?? []) b.setAttribute('aria-pressed', String(b.dataset.value === value));
    if (this.last && this.env) m.body.update(this.last, m.placement.views, this.env);
    this.onLayoutChange(this.layout);
  }

  update(snap: Snapshot, env: CardEnv) {
    this.last = snap;
    this.env = env;
    for (const m of this.mounted) m.body.update(snap, m.placement.views, env);
  }
}
