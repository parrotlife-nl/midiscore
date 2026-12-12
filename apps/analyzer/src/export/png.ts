/**
 * PNG snapshot of the dashboard (proposal §12), with no rendering library: each card's own canvases and SVGs are
 * drawn into one canvas at their on-screen places, with the card's title and main readout as text. A card whose
 * picture can't be drawn faithfully (an SVG the browser refuses to rasterise) keeps its title and text readout.
 */

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type Graphic = HTMLCanvasElement | SVGSVGElement;

export interface CardShot {
  id: string;
  box: Box;
  title: string;
  titleBox: Box;
  titleFont: string;
  /** The card's main readout (its big figure), or its text when it has none. */
  readout: string;
  /** Where the big figure is on screen; null when the card has none and the text goes under the title. */
  readoutBox: Box | null;
  readoutFont: string;
  graphics: { el: Graphic; box: Box }[];
}

export interface DashboardShot {
  w: number;
  h: number;
  cards: CardShot[];
}

export interface Palette {
  bg: string;
  card: string;
  line: string;
  text: string;
  dim: string;
  font: string;
}

const FALLBACK_FONT = '13px system-ui, sans-serif';
const READOUT_MAX = 160;

function rel(el: Element, origin: DOMRect): Box {
  const r = el.getBoundingClientRect();
  return { x: r.left - origin.left, y: r.top - origin.top, w: r.width, h: r.height };
}

const fontOf = (el: Element) => getComputedStyle(el).font || FALLBACK_FONT;
const squash = (s: string | null) => (s ?? '').replace(/\s+/g, ' ').trim();

/** Text of a card body without what its graphics hold (SVG labels are drawn with the SVG). */
function bodyText(body: Element): string {
  const copy = body.cloneNode(true) as Element;
  copy.querySelectorAll('svg, canvas, button, select, input, .sr-only').forEach((n) => n.remove());
  const text = squash(copy.textContent);
  return text.length > READOUT_MAX ? `${text.slice(0, READOUT_MAX - 1)}…` : text;
}

/** Where everything is, relative to the dashboard grid's top-left corner. */
export function dashboardShot(grid: HTMLElement): DashboardShot {
  const origin = grid.getBoundingClientRect();
  const cards: CardShot[] = [];
  for (const frame of grid.querySelectorAll<HTMLElement>('.card')) {
    const box = rel(frame, origin);
    if (box.w <= 0 || box.h <= 0) continue;
    const h2 = frame.querySelector('.card-head h2');
    const body = frame.querySelector('.card-body');
    const big = body?.querySelector('.big') ?? null;
    const graphics: CardShot['graphics'] = [];
    // The head's view switches are controls, not content; an SVG inside another one is drawn with its parent.
    for (const el of body?.querySelectorAll<Graphic>('canvas, svg') ?? []) {
      if (el.parentElement?.closest('svg')) continue;
      const b = rel(el, origin);
      if (b.w > 0 && b.h > 0) graphics.push({ el, box: b });
    }
    cards.push({
      id: frame.dataset.card ?? '',
      box,
      title: squash(h2?.textContent ?? ''),
      titleBox: h2 ? rel(h2, origin) : { x: box.x + 8, y: box.y + 4, w: box.w - 16, h: 20 },
      titleFont: h2 ? fontOf(h2) : FALLBACK_FONT,
      readout: big ? squash(big.textContent) : body ? bodyText(body) : '',
      readoutBox: big ? rel(big, origin) : null,
      readoutFont: big ? fontOf(big) : FALLBACK_FONT,
      graphics,
    });
  }
  const w = Math.max(origin.width, ...cards.map((c) => c.box.x + c.box.w));
  const h = Math.max(origin.height, ...cards.map((c) => c.box.y + c.box.h));
  return { w: Math.ceil(w), h: Math.ceil(h), cards };
}

/** The presentation properties an SVG takes from the page's CSS, which a standalone SVG image would lose. */
const SVG_STYLE = ['fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-linecap', 'opacity', 'fill-opacity', 'stroke-opacity', 'font-family', 'font-size', 'font-weight', 'text-anchor', 'dominant-baseline', 'visibility', 'display'];

/** The SVG as a self-contained data URL: computed styles inlined, so token colours survive leaving the page. */
export function svgDataUrl(svg: SVGSVGElement, box: Box): string {
  const copy = svg.cloneNode(true) as SVGSVGElement;
  const from = [svg, ...svg.querySelectorAll('*')];
  const to = [copy, ...copy.querySelectorAll('*')];
  from.forEach((el, i) => {
    const cs = getComputedStyle(el);
    const style = SVG_STYLE.map((p) => [p, cs.getPropertyValue(p)]).filter(([, v]) => v).map(([p, v]) => `${p}:${v}`).join(';');
    if (style) to[i].setAttribute('style', style);
  });
  copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  copy.setAttribute('width', String(box.w));
  copy.setAttribute('height', String(box.h));
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(copy))}`;
}

/** A drawable for the graphic, or null when it can't be drawn faithfully. */
export type Loader = (g: { el: Graphic; box: Box }) => Promise<CanvasImageSource | null>;

export const loadGraphic: Loader = ({ el, box }) => {
  if (el instanceof HTMLCanvasElement) return Promise.resolve(el);
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = svgDataUrl(el, box);
  });
};

/** `text` cut with an ellipsis to fit `max` pixels. */
function fit(ctx: CanvasRenderingContext2D, text: string, max: number): string {
  if (ctx.measureText(text).width <= max) return text;
  let s = text;
  while (s.length > 1 && ctx.measureText(`${s}…`).width > max) s = s.slice(0, -1);
  return `${s}…`;
}

/**
 * Draws the shot into `ctx` (already scaled to CSS pixels). Returns the titles of the cards drawn as text only (a
 * picture that failed, or a card whose content is neither a picture nor a big figure), so the user is told.
 */
export async function paintDashboard(ctx: CanvasRenderingContext2D, shot: DashboardShot, pal: Palette, load: Loader = loadGraphic): Promise<string[]> {
  const textOnly: string[] = [];
  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, shot.w, shot.h);
  ctx.textBaseline = 'top';
  for (const c of shot.cards) {
    ctx.fillStyle = pal.card;
    ctx.fillRect(c.box.x, c.box.y, c.box.w, c.box.h);
    ctx.strokeStyle = pal.line;
    ctx.lineWidth = 1;
    ctx.strokeRect(c.box.x + 0.5, c.box.y + 0.5, c.box.w - 1, c.box.h - 1);
    ctx.fillStyle = pal.text;
    ctx.font = c.titleFont;
    ctx.fillText(fit(ctx, c.title, c.titleBox.w), c.titleBox.x, c.titleBox.y);

    let faithful = true;
    for (const g of c.graphics) {
      const img = await load(g);
      if (img) ctx.drawImage(img, g.box.x, g.box.y, g.box.w, g.box.h);
      else faithful = false;
    }
    if (!faithful) textOnly.push(c.title);
    if (!c.readout) continue;
    if (c.readoutBox) {
      ctx.fillStyle = pal.text;
      ctx.font = c.readoutFont;
      ctx.fillText(fit(ctx, c.readout, c.readoutBox.w), c.readoutBox.x, c.readoutBox.y);
    } else if (!c.graphics.length || !faithful) {
      // No big figure and no (drawable) picture: the card's text, under its title, stands in for it.
      ctx.fillStyle = pal.dim;
      ctx.font = pal.font;
      const x = c.box.x + (c.titleBox.x - c.box.x);
      const y = c.titleBox.y + c.titleBox.h + 8;
      ctx.fillText(fit(ctx, c.readout, c.box.w - 2 * (x - c.box.x)), x, y);
      if (faithful) textOnly.push(c.title);
    }
  }
  return textOnly;
}

/** Browsers refuse canvases past 16384 px a side or about 268 million px in all; a huge dashboard is drawn smaller. */
export const MAX_SIDE = 16384;
export const MAX_AREA = 268_000_000;

export function canvasScale(w: number, h: number, dpr: number): number {
  return Math.min(dpr, MAX_SIDE / w, MAX_SIDE / h, Math.sqrt(MAX_AREA / (w * h)));
}

/** The page's tokens, so the PNG looks like the dashboard. */
export function pagePalette(): Palette {
  const cs = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback;
  return { bg: v('--frame-0', '#17181a'), card: v('--frame-1', '#1f2124'), line: v('--line', '#383c42'), text: v('--text', '#e6e7e9'), dim: v('--text-dim', '#9aa0a8'), font: `${v('--fs-body', '13px')} ${v('--font-ui', 'system-ui, sans-serif')}` };
}

export async function dashboardPng(grid: HTMLElement): Promise<{ blob: Blob; textOnly: string[] }> {
  const shot = dashboardShot(grid);
  const scale = canvasScale(Math.max(1, shot.w), Math.max(1, shot.h), window.devicePixelRatio || 1);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(shot.w * scale));
  canvas.height = Math.max(1, Math.round(shot.h * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('this browser cannot draw the snapshot');
  ctx.scale(scale, scale);
  const textOnly = await paintDashboard(ctx, shot, pagePalette());
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('this browser cannot make a PNG'))), 'image/png'));
  return { blob, textOnly };
}
