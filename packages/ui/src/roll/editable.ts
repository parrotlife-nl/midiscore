/**
 * Editable piano roll (Toolbox proposal §6): one lane per track and channel, drum lanes with voice names, a
 * velocity lane below, a bar ruler on top. The roll never changes the host's data: it draws what `setData` gives
 * it and reports what the user selected, by the host's note ids.
 */
import { h, select } from '../dom';
import {
  HEADER_H, LABEL_W, ROLL_GRIDS, RULER_H, VEL_H, bbt, firstVisible, gridTicks, isBlackKey, laneTop, noteAt, noteRect,
  notesAtLabel, notesInBox, rollBars, rollLanes, rowName, rowY, tickToX, xToTick,
  type DrumNamer, type RollBar, type RollData, type RollLane, type RollLayout, type RollNote,
} from './model';
import './roll.css';

const MIN_PPB = 2;
const MAX_PPB = 480;
/** Pointer travel, in pixels, below which a press counts as a click. */
const CLICK_SLOP = 3;
const HINT = 'Click a note to select it; Shift or Ctrl+click adds or removes one; drag on empty space to select several.';

/** Pointer tools of the roll. */
export type RollTool = 'select';

/** Options of an editable roll. */
export interface RollOptions {
  /** Voice names for drum rows (from the device profile); unnamed pitches show their note name. */
  drumName?: DrumNamer;
  /** Called once after every change of the selection, with the selected note ids. */
  selectionChanged?: (ids: ReadonlySet<string>) => void;
}

type Drag =
  /** On a note: a click without travel narrows a group selection to this note. */
  | { kind: 'press'; id: string; x0: number; y0: number; collapse: boolean; moved: boolean }
  /** On empty space: a rubber band adding to `base`. */
  | { kind: 'box'; x0: number; y0: number; x1: number; y1: number; base: Set<string> };

interface Colors {
  frame0: string;
  frame1: string;
  line: string;
  text: string;
  textDim: string;
  accent: string;
  data: string;
  focus: string;
  fontUi: string;
  fontNum: string;
}

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const ghostKey = (n: RollNote) => `${n.track}:${n.ch}:${n.pitch}:${n.start}:${n.end}:${n.vel}`;
const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every((k) => b.has(k));

export class EditableRoll {
  readonly el: HTMLElement;
  private canvas: HTMLCanvasElement;
  private scroller: HTMLElement;
  private spacer: HTMLElement;
  private status: HTMLElement;

  private data: RollData = { notes: [], ppq: 480, meters: [], length: 0, trackNames: [] };
  private lanes: RollLane[] = [];
  private bars: RollBar[] = [];
  private byId = new Map<string, RollNote>();
  private ghostKeys = new Set<string>();
  private selected = new Set<string>();
  /** The selection a box drag would give, drawn while dragging. */
  private preview: Set<string> | null = null;
  private ppb = 32; // pixels per beat (quarter)
  private fitted = false;
  private drag: Drag | null = null;
  private colors: Colors | null = null;
  private resizer: ResizeObserver;
  private darkQuery: MediaQueryList;
  private onScheme = () => this.refreshColors();
  private fitFrame = 0;
  private destroyed = false;

  tool: RollTool = 'select';
  grid = '1/16';
  /** Draw `RollData.ghost` faint underneath and outline notes that differ from it. */
  overlay = false;
  playhead = 0;
  playing = false;
  /** Loop range in ticks, drawn on the ruler and the grid. */
  loop: [number, number] | null = null;
  /** Milliseconds the last frame took to draw, for the large-file check. */
  lastDrawMs = 0;
  /** Lanes and notes the last frame drew, for tests and the large-file check: off-screen ones are skipped. */
  lastDrawStats = { lanes: 0, notes: 0 };

  constructor(private opts: RollOptions = {}) {
    const btn = (label: string, title: string, on: () => void) => h('button', { class: 'mt-roll-btn', type: 'button', title, 'aria-label': title.split(' (')[0], onclick: on }, label);
    const gridSel = select(ROLL_GRIDS, this.grid, (v) => {
      this.grid = v;
      this.draw();
    }, { 'aria-label': 'Grid' });
    const overlay = h('input', { type: 'checkbox', 'aria-label': 'Show original' });
    overlay.addEventListener('change', () => {
      this.overlay = overlay.checked;
      this.draw();
    });
    const tools = h('div', { class: 'mt-roll-tools', role: 'toolbar', 'aria-label': 'Piano roll tools' },
      h('label', {}, 'Grid ', gridSel),
      btn('−', 'Zoom out (Ctrl+wheel)', () => this.zoom(1 / 1.5)),
      btn('+', 'Zoom in (Ctrl+wheel)', () => this.zoom(1.5)),
      btn('Fit', 'Fit the whole file', () => this.fit()),
      h('label', { title: 'Original notes faint underneath, changed notes outlined' }, overlay, ' Show original'));
    this.canvas = h('canvas', { 'aria-hidden': 'true' });
    this.spacer = h('div', { class: 'mt-roll-spacer' });
    this.scroller = h('div', { class: 'mt-roll-scroll', tabindex: 0, role: 'application', 'aria-label': 'Piano roll editor', 'aria-roledescription': 'piano roll' }, this.spacer);
    const area = h('div', { class: 'mt-roll-area' }, this.canvas, this.scroller);
    this.status = h('p', { class: 'mt-roll-status', role: 'status', 'aria-live': 'polite', 'aria-label': 'Selection' }, HINT);
    this.el = h('div', { class: 'mt-roll', 'data-selected': 0 }, tools, area, this.status);

    this.scroller.addEventListener('scroll', () => this.draw());
    this.scroller.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    this.scroller.addEventListener('pointerdown', (e) => this.onDown(e));
    this.scroller.addEventListener('pointermove', (e) => this.onMove(e));
    this.scroller.addEventListener('pointerup', (e) => this.onUp(e));
    this.scroller.addEventListener('pointercancel', () => {
      this.drag = null;
      this.preview = null;
      this.draw();
    });
    this.scroller.addEventListener('keydown', (e) => this.onKey(e));
    this.resizer = new ResizeObserver(() => this.layout());
    this.resizer.observe(area);
    // Colours come from CSS tokens, which follow the system scheme; a host theme class calls refreshColors() itself.
    this.darkQuery = matchMedia('(prefers-color-scheme: dark)');
    this.darkQuery.addEventListener('change', this.onScheme);
  }

  /** Stops observing and listening; later calls draw nothing. */
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.resizer.disconnect();
    this.darkQuery.removeEventListener('change', this.onScheme);
    if (this.fitFrame) cancelAnimationFrame(this.fitFrame);
    this.fitFrame = 0;
    this.drag = null;
  }

  /** Re-reads the colour tokens and redraws; call it after switching the page theme. */
  refreshColors() {
    this.colors = null;
    this.draw();
  }

  focus() {
    this.scroller.focus({ preventScroll: true });
  }

  get focused(): boolean {
    return document.activeElement === this.scroller;
  }

  // ── data ──

  /** Shows new data; selected ids that still exist stay selected. */
  setData(d: RollData) {
    if (this.destroyed) return;
    this.data = d;
    this.lanes = rollLanes(d.notes, d.trackNames);
    this.bars = rollBars(d.meters, d.ppq, d.length);
    this.byId = new Map(d.notes.map((n) => [n.id, n]));
    this.ghostKeys = new Set((d.ghost ?? []).map(ghostKey));
    const kept = new Set([...this.selected].filter((id) => this.byId.has(id)));
    if (!this.fitted) {
      this.fitted = true;
      this.fitFrame = requestAnimationFrame(() => {
        this.fitFrame = 0;
        this.fit(true);
      });
    }
    if (kept.size !== this.selected.size) this.setSelection(kept);
    this.layout();
  }

  /** Bars of the current data, for positions and loops. */
  get barList(): readonly RollBar[] {
    return this.bars;
  }

  // ── selection ──

  /** Selects exactly these notes; unknown ids are ignored. */
  select(ids: Iterable<string>) {
    this.setSelection(new Set([...ids].filter((id) => this.byId.has(id))));
  }

  selectAll() {
    this.setSelection(new Set(this.byId.keys()));
  }

  selectNone() {
    this.setSelection(new Set());
  }

  get selectedIds(): ReadonlySet<string> {
    return this.selected;
  }

  selectedNotes(): RollNote[] {
    const out: RollNote[] = [];
    for (const id of this.selected) {
      const n = this.byId.get(id);
      if (n) out.push(n);
    }
    return out;
  }

  /** Tick range covered by the selection, or null. */
  selectionRange(): [number, number] | null {
    const ns = this.selectedNotes();
    if (!ns.length) return null;
    let a = Infinity;
    let b = -Infinity;
    for (const n of ns) {
      a = Math.min(a, n.start);
      b = Math.max(b, n.end);
    }
    return [a, b];
  }

  private setSelection(next: Set<string>) {
    if (sameSet(next, this.selected)) return this.draw();
    this.selected = next;
    const ns = this.selectedNotes();
    if (ns.length === 1) {
      const n = ns[0];
      this.status.textContent = `1 note selected: ${rowName(n.pitch, n.ch, n.ch === 9, this.opts.drumName)}, ${bbt(this.bars, n.start)}, velocity ${n.vel}`;
    } else this.status.textContent = ns.length ? `${ns.length} notes selected` : HINT;
    this.el.dataset.selected = String(ns.length);
    this.opts.selectionChanged?.(this.selected);
    this.draw();
  }

  // ── geometry ──

  /** Where everything sits right now; feed it to the model's hit-tests. */
  geometry(): RollLayout {
    return { lanes: this.lanes, ppt: this.ppt, scrollX: this.scroller.scrollLeft, scrollY: this.scroller.scrollTop };
  }

  /** Centre of a note in client coordinates (for end-to-end tests), or null when it isn't drawn. */
  noteCenter(id: string): { x: number; y: number } | null {
    const n = this.byId.get(id);
    const r = n && noteRect(this.geometry(), n);
    if (!r) return null;
    const box = this.scroller.getBoundingClientRect();
    return { x: box.left + r.x + Math.min(r.w / 2, 6), y: box.top + r.y + r.h / 2 };
  }

  private get ppt() {
    return this.ppb / this.data.ppq;
  }
  private get w() {
    return this.scroller.clientWidth;
  }
  private get h() {
    return this.scroller.clientHeight;
  }
  private get endTick() {
    const last = this.bars[this.bars.length - 1];
    return last ? last.tick + last.len : this.data.length;
  }
  private get lanesH() {
    const l = this.lanes[this.lanes.length - 1];
    return l ? l.y + l.height : 0;
  }

  // ── view ──

  layout() {
    if (this.destroyed) return;
    this.spacer.style.width = `${Math.ceil(LABEL_W + this.endTick * this.ppt + 40)}px`;
    this.spacer.style.height = `${RULER_H + this.lanesH + VEL_H}px`;
    this.draw();
  }

  /** Zooms time by a factor, keeping the tick under `atX` in place. */
  zoom(f: number, atX = LABEL_W + (this.w - LABEL_W) / 2) {
    const tick = xToTick(this.geometry(), atX);
    this.ppb = Math.max(MIN_PPB, Math.min(MAX_PPB, this.ppb * f));
    this.layout();
    this.scroller.scrollLeft = Math.max(0, tick * this.ppt - (atX - LABEL_W));
    this.draw();
  }

  /** Fits the whole file in the width; the first fit keeps notes readable on very short or long files. */
  fit(initial = false) {
    const avail = this.w - LABEL_W - 24;
    if (avail <= 0) return;
    const beats = Math.max(1, this.endTick / this.data.ppq);
    this.ppb = Math.max(initial ? 8 : MIN_PPB, Math.min(initial ? 64 : MAX_PPB, avail / beats));
    this.layout();
    this.scroller.scrollLeft = 0;
  }

  /** Keeps the playhead in view while playing. */
  follow() {
    const x = tickToX(this.geometry(), this.playhead);
    if (x < LABEL_W || x > this.w - 24) this.scroller.scrollLeft = Math.max(0, this.playhead * this.ppt - 24);
  }

  private readColors(): Colors {
    return (this.colors ??= {
      frame0: css('--frame-0'), frame1: css('--frame-1'), line: css('--line'), text: css('--text'), textDim: css('--text-dim'),
      accent: css('--accent'), data: css('--data'), focus: css('--focus'), fontUi: css('--font-ui'), fontNum: css('--font-num'),
    });
  }

  draw() {
    if (this.destroyed) return;
    const cv = this.canvas;
    const w = this.w;
    const h = this.h;
    if (!w || !h) return;
    const g = cv.getContext('2d');
    if (!g) return;
    const t0 = performance.now();
    const dpr = window.devicePixelRatio || 1;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
      cv.style.width = `${w}px`;
      cv.style.height = `${h}px`;
    }
    const c = this.readColors();
    const v = this.geometry();
    const X = (tick: number) => tickToX(v, tick);
    const sel = this.preview ?? this.selected;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = c.frame0;
    g.fillRect(0, 0, w, h);
    const noteBottom = h - VEL_H;
    const gridBottom = Math.min(noteBottom, RULER_H + this.lanesH - v.scrollY);
    const tA = Math.max(0, xToTick(v, LABEL_W));
    const tB = xToTick(v, w);
    const endX = X(this.endTick);
    const onScreen = (l: RollLane) => {
      const top = laneTop(v, l);
      return top <= noteBottom && top + l.height >= RULER_H;
    };

    // lanes: header strips, black-key rows, drum row lines
    g.save();
    g.beginPath();
    g.rect(LABEL_W, RULER_H, w - LABEL_W, noteBottom - RULER_H);
    g.clip();
    const stats = { lanes: 0, notes: 0 };
    for (const l of this.lanes) {
      if (!onScreen(l)) continue;
      stats.lanes++;
      const top = laneTop(v, l);
      g.fillStyle = c.frame1;
      g.fillRect(LABEL_W, top, w, HEADER_H);
      for (let r = 0; r < l.rows.length; r++) {
        if (l.drum ? r === 0 : !isBlackKey(l.rows[r])) continue;
        g.globalAlpha = l.drum ? 0.35 : 0.55;
        g.fillStyle = l.drum ? c.line : c.frame1;
        g.fillRect(LABEL_W, rowY(v, l, r), Math.min(w, endX) - LABEL_W, l.drum ? 1 : l.rowH);
      }
      g.globalAlpha = 1;
      g.fillStyle = c.line;
      g.fillRect(LABEL_W, top + l.height - 1, w, 1);
    }
    // bar and beat lines, grid steps when there is room
    const step = gridTicks(this.grid, this.data.ppq);
    for (const b of this.bars) {
      if (b.tick > tB) break;
      if (b.tick + b.len < tA) continue;
      g.fillStyle = c.textDim;
      g.globalAlpha = 0.5;
      g.fillRect(Math.round(X(b.tick)) + 0.5, RULER_H, 1, gridBottom - RULER_H);
      g.fillStyle = c.line;
      g.globalAlpha = 0.9;
      for (let k = 1; k < b.beats; k++) g.fillRect(Math.round(X(b.tick + k * b.beatLen)) + 0.5, RULER_H, 1, gridBottom - RULER_H);
      if (step && step * v.ppt >= 10 && step < b.beatLen) {
        g.globalAlpha = 0.35;
        for (let t = b.tick + step; t < b.tick + b.len - 1; t += step) if (Math.abs((t - b.tick) % b.beatLen) > 1) g.fillRect(Math.round(X(t)) + 0.5, RULER_H, 1, gridBottom - RULER_H);
      }
      g.globalAlpha = 1;
    }
    if (endX < w) {
      g.fillStyle = c.frame1;
      g.fillRect(endX, RULER_H, w - endX, noteBottom - RULER_H);
    }
    if (this.loop) {
      const [la, lb] = [X(this.loop[0]), X(this.loop[1])];
      g.fillStyle = c.text;
      g.globalAlpha = 0.05;
      g.fillRect(la, RULER_H, lb - la, noteBottom - RULER_H);
      g.globalAlpha = 0.5;
      g.fillStyle = c.focus;
      g.fillRect(Math.round(la) - 1, RULER_H, 1, noteBottom - RULER_H);
      g.fillRect(Math.round(lb), RULER_H, 1, noteBottom - RULER_H);
      g.globalAlpha = 1;
    }
    // the other version underneath
    const ghost = this.overlay ? this.data.ghost : undefined;
    if (ghost) {
      g.fillStyle = c.textDim;
      g.globalAlpha = 0.25;
      for (const n of ghost) {
        if (n.end < tA || n.start > tB) continue;
        const r = noteRect(v, n);
        if (r && r.y < noteBottom && r.y + r.h > RULER_H) g.fillRect(r.x, r.y, r.w, r.h);
      }
      g.globalAlpha = 1;
    }
    // notes; selected ones also get an outline, so selection never rests on colour alone
    for (const l of this.lanes) {
      if (!onScreen(l)) continue;
      for (let i = firstVisible(l, tA); i < l.notes.length; i++) {
        const n = l.notes[i];
        if (n.start > tB) break;
        if (n.end < tA) continue;
        const r = noteRect(v, n);
        if (!r) continue;
        stats.notes++;
        const on = sel.has(n.id);
        g.globalAlpha = on ? 1 : 0.45 + (n.vel / 127) * 0.55;
        g.fillStyle = on ? c.accent : c.data;
        g.fillRect(r.x, r.y, r.w, r.h);
        g.globalAlpha = 1;
        if (on) {
          g.strokeStyle = c.text;
          g.strokeRect(r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1);
        } else if (ghost && !this.ghostKeys.has(ghostKey(n))) {
          g.strokeStyle = c.focus;
          g.strokeRect(r.x - 0.5, r.y - 0.5, r.w + 1, r.h + 1);
        }
      }
    }
    const d = this.drag;
    if (d?.kind === 'box') {
      g.strokeStyle = c.focus;
      g.setLineDash([4, 3]);
      g.strokeRect(Math.min(d.x0, d.x1) + 0.5, Math.min(d.y0, d.y1) + 0.5, Math.abs(d.x1 - d.x0), Math.abs(d.y1 - d.y0));
      g.setLineDash([]);
    }
    g.restore();

    // labels: lane names, note or drum names per row
    g.fillStyle = c.frame1;
    g.fillRect(0, RULER_H, LABEL_W, noteBottom - RULER_H);
    g.save();
    g.beginPath();
    g.rect(0, RULER_H, LABEL_W, noteBottom - RULER_H);
    g.clip();
    for (const l of this.lanes) {
      if (!onScreen(l)) continue;
      const top = laneTop(v, l);
      g.fillStyle = c.text;
      g.font = `600 12px ${c.fontUi}`;
      g.fillText(fitText(g, l.name, LABEL_W - 12), 6, top + 13);
      g.font = `${l.drum ? 11 : 10}px ${l.drum ? c.fontUi : c.fontNum}`;
      for (let r = 0; r < l.rows.length; r++) {
        const p = l.rows[r];
        const y = rowY(v, l, r);
        if (y + l.rowH < RULER_H || y > noteBottom) continue;
        if (!l.drum && isBlackKey(p)) {
          g.fillStyle = c.frame0;
          g.fillRect(LABEL_W - 28, y, 28, l.rowH);
        }
        // Piano rows name every C, and every row once they are tall enough to read.
        const label = l.drum || p % 12 === 0 || l.rowH >= 12 ? rowName(p, l.ch, l.drum, this.opts.drumName) : '';
        if (label) {
          g.fillStyle = l.drum ? c.text : c.textDim;
          g.fillText(fitText(g, label, LABEL_W - 12), l.drum ? 8 : LABEL_W - 30 - g.measureText(label).width, y + Math.min(l.rowH, 12) - 1);
        }
      }
      g.fillStyle = c.line;
      g.fillRect(0, top + l.height - 1, LABEL_W, 1);
    }
    g.restore();
    g.fillStyle = c.line;
    g.fillRect(LABEL_W - 1, RULER_H, 1, noteBottom - RULER_H);

    // ruler
    g.fillStyle = c.frame1;
    g.fillRect(0, 0, w, RULER_H);
    g.fillStyle = c.line;
    g.fillRect(0, RULER_H - 1, w, 1);
    g.save();
    g.beginPath();
    g.rect(LABEL_W, 0, w - LABEL_W, RULER_H);
    g.clip();
    if (this.loop) {
      // The loop as a band with a marker at each end; the focus colour keeps it apart from the playhead's.
      const [la, lb] = [X(this.loop[0]), X(this.loop[1])];
      g.fillStyle = c.focus;
      g.globalAlpha = 0.3;
      g.fillRect(la, 0, lb - la, RULER_H - 1);
      g.globalAlpha = 1;
      for (const [ex, dir] of [[la, 1], [lb, -1]] as const) {
        g.fillRect(Math.round(ex) - 1, 0, 2, RULER_H - 1);
        g.beginPath();
        g.moveTo(ex, 0);
        g.lineTo(ex + dir * 7, 0);
        g.lineTo(ex, 7);
        g.closePath();
        g.fill();
      }
    }
    g.font = `11px ${c.fontNum}`;
    let lastLabel = -1e9;
    for (const b of this.bars) {
      if (b.tick > tB) break;
      const bx = X(b.tick);
      if (b.tick + b.len < tA || bx - lastLabel < 28) continue;
      lastLabel = bx;
      g.fillStyle = c.textDim;
      g.fillRect(Math.round(bx), 4, 1, RULER_H - 5);
      g.fillStyle = c.text;
      g.fillText(String(b.n), bx + 3, 13);
    }
    g.restore();
    g.fillStyle = c.textDim;
    g.font = `11px ${c.fontUi}`;
    g.fillText('Bar', 6, 13);

    // velocity lane
    const vt = noteBottom;
    g.fillStyle = c.frame1;
    g.fillRect(0, vt, w, VEL_H);
    g.fillStyle = c.line;
    g.fillRect(0, vt, w, 1);
    g.fillStyle = c.textDim;
    g.fillText('Velocity', 6, vt + 14);
    g.save();
    g.beginPath();
    g.rect(LABEL_W, vt + 1, w - LABEL_W, VEL_H - 1);
    g.clip();
    const vh = VEL_H - 10;
    const base = vt + VEL_H - 4;
    for (const l of this.lanes)
      for (let i = firstVisible(l, tA); i < l.notes.length; i++) {
        const n = l.notes[i];
        if (n.start > tB) break;
        if (n.start < tA) continue;
        const bh = (n.vel / 127) * vh;
        const on = sel.has(n.id);
        g.fillStyle = on ? c.accent : c.data;
        g.globalAlpha = on ? 1 : 0.6;
        g.fillRect(Math.round(X(n.start)), base - bh, on ? 4 : 3, bh);
      }
    g.globalAlpha = 1;
    g.restore();

    // playhead
    const px = X(this.playhead);
    if (px >= LABEL_W && px <= w && (this.playing || this.playhead > 0)) {
      g.fillStyle = c.accent;
      g.fillRect(Math.round(px), 0, 2, h);
    }
    this.lastDrawStats = stats;
    this.lastDrawMs = performance.now() - t0;
    this.el.dataset.drawMs = this.lastDrawMs.toFixed(1);
  }

  // ── pointer ──

  private local(e: MouseEvent) {
    const r = this.scroller.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private onKey(e: KeyboardEvent) {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      this.selectAll();
    } else if (e.key === 'Escape') this.selectNone();
  }

  private onWheel(e: WheelEvent) {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    this.zoom(e.deltaY < 0 ? 1.25 : 0.8, this.local(e).x);
  }

  private onDown(e: PointerEvent) {
    if (e.button !== 0) return;
    const { x, y } = this.local(e);
    if (x > this.w || y > this.h) return; // on a scrollbar
    this.scroller.focus();
    e.preventDefault();
    // The ruler and the velocity lane only show things for now; their gestures come with editing.
    if (y < RULER_H || y > this.h - VEL_H) return;
    this.scroller.setPointerCapture(e.pointerId);
    const v = this.geometry();
    const add = e.shiftKey || e.ctrlKey || e.metaKey;
    if (x < LABEL_W) {
      const ids = notesAtLabel(v, y).map((n) => n.id);
      this.setSelection(new Set(add ? [...this.selected, ...ids] : ids));
      return;
    }
    const hit = noteAt(v, x, y);
    if (hit) {
      if (add) {
        const next = new Set(this.selected);
        if (!next.delete(hit.id)) next.add(hit.id);
        this.setSelection(next);
        return;
      }
      // Pressing a note that is already part of the selection keeps the group, so a drag can carry all of it.
      const collapse = this.selected.has(hit.id);
      if (!collapse) this.setSelection(new Set([hit.id]));
      this.drag = { kind: 'press', id: hit.id, x0: x, y0: y, collapse, moved: false };
      return;
    }
    const base = add ? new Set(this.selected) : new Set<string>();
    this.drag = { kind: 'box', x0: x, y0: y, x1: x, y1: y, base };
    this.preview = base;
    this.draw();
  }

  private onMove(e: PointerEvent) {
    const d = this.drag;
    if (!d) return;
    const { x, y } = this.local(e);
    if (d.kind === 'press') {
      if (Math.abs(x - d.x0) >= CLICK_SLOP || Math.abs(y - d.y0) >= CLICK_SLOP) d.moved = true;
      return;
    }
    d.x1 = x;
    d.y1 = y;
    const preview = new Set(d.base);
    if (Math.abs(d.x1 - d.x0) > 2 || Math.abs(d.y1 - d.y0) > 2) for (const n of notesInBox(this.geometry(), d.x0, d.y0, d.x1, d.y1)) preview.add(n.id);
    this.preview = preview;
    this.draw();
  }

  private onUp(e: PointerEvent) {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    if (this.scroller.hasPointerCapture(e.pointerId)) this.scroller.releasePointerCapture(e.pointerId);
    if (d.kind === 'press') {
      if (d.collapse && !d.moved) this.setSelection(new Set([d.id]));
      return;
    }
    const next = this.preview ?? d.base;
    this.preview = null;
    this.setSelection(next);
  }
}

function fitText(g: CanvasRenderingContext2D, s: string, max: number): string {
  if (g.measureText(s).width <= max) return s;
  let t = s;
  while (t.length > 1 && g.measureText(`${t}…`).width > max) t = t.slice(0, -1);
  return `${t}…`;
}
