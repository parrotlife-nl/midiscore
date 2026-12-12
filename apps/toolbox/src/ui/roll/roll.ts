/**
 * Editable piano roll (Toolbox §5, §10): a local stand-in for the editable mode of `packages/ui`'s roll, kept
 * self-contained (DOM, canvas and the edit list it produces) so Core can lift it later. It never changes the
 * file itself: every change goes out as a list of hand edits, and the new file comes back through `setData`.
 */
import type { Edit } from '../../edit';
import type { MeterPoint, Note } from '../../notes';
import { GRIDS, HEADER_H, barsOf, bbt, buildLanes, drumName, firstVisible, gridTicks, isBlackKey, noteName, snapTo, type Bar, type Lane } from './model';

const LABEL_W = 132;
const RULER_H = 20;
const VEL_H = 64;
const MIN_PPB = 2;
const MAX_PPB = 480;

export interface RollData {
  notes: Note[];
  ppq: number;
  meters: MeterPoint[];
  /** Length of the music in ticks: the grid ends here (rounded up to its bar). */
  length: number;
  trackNames: string[];
  /** The original's notes, drawn faint under the edited ones when the overlay is on. */
  ghost?: Note[];
}

/** Where a note should be after an edit, to select it again in the new file. */
export interface Target {
  track: number;
  ch: number;
  pitch: number;
  start: number;
  end: number;
}

export interface RollHost {
  /** Applies edits as one history step, or replaces the previous step when `merge` names it; returns a token for later merging. */
  edit(edits: Edit[], label: string, select: Target[], merge?: number): number;
  /** The token of the last step if it is still the last one and its input unchanged; otherwise anything else. */
  token(): number;
  seek(tick: number): void;
  /** A loop range set or changed on the ruler. */
  setLoop(range: [number, number]): void;
  selectionChanged(): void;
}

type Drag =
  | { kind: 'move'; anchor: Note; x0: number; y0: number; dt: number; dp: number; moved: boolean }
  | { kind: 'resize'; anchor: Note; x0: number; dEnd: number; moved: boolean }
  | { kind: 'draw'; lane: Lane; pitch: number; start: number; end: number }
  | { kind: 'box'; x0: number; y0: number; x1: number; y1: number; add: Set<string> }
  | { kind: 'velbar'; note: Note; vel: number }
  | { kind: 'velline'; x0: number; v0: number; x1: number; v1: number }
  /** On the ruler: a click moves the playhead, a drag sets a loop of whole bars, dragging a loop edge moves it. */
  | { kind: 'ruler'; x0: number; edge: 0 | 1 | null; moved: boolean; shift: boolean; before: [number, number] | null };

/** Keyboard nudges of one kind in a row merge into one step, built from the notes as they were before the first. */
interface Nudge {
  kind: string;
  base: Note[];
  total: number;
  token: number;
  at: number;
}

const keyOf = (n: { on: [number, number] }) => `${n.on[0]}:${n.on[1]}`;
const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

export class EditableRoll {
  readonly el: HTMLElement;
  private canvas: HTMLCanvasElement;
  private scroller: HTMLElement;
  private spacer: HTMLElement;
  private status: HTMLElement;
  private toolBtns: Record<'select' | 'draw', HTMLButtonElement>;
  private gridSel: HTMLSelectElement;
  private overlayChk: HTMLInputElement;

  private data: RollData = { notes: [], ppq: 480, meters: [], length: 0, trackNames: [] };
  private lanes: Lane[] = [];
  private bars: Bar[] = [];
  private byKey = new Map<string, Note>();
  private ghostKeys = new Set<string>();
  selected = new Set<string>();
  private ppb = 32; // pixels per beat (quarter)
  private fitted = false;
  tool: 'select' | 'draw' = 'select';
  grid = '1/16';
  overlay = false;
  playhead = 0;
  playing = false;
  loop: [number, number] | null = null;
  private drag: Drag | null = null;
  private clip: { track: number; ch: number; pitch: number; vel: number; dt: number; len: number }[] = [];
  private nudge: Nudge | null = null;
  private colors: Record<string, string> = {};
  /** Milliseconds the last frame took to draw, for the large-file check. */
  lastDrawMs = 0;

  constructor(private host: RollHost) {
    const mk = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text = '') => {
      const e = document.createElement(tag);
      for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
      if (text) e.textContent = text;
      return e;
    };
    this.el = mk('div', { class: 'roll' });
    (this.el as unknown as { roll: EditableRoll }).roll = this;
    const tools = mk('div', { class: 'rolltools', role: 'toolbar', 'aria-label': 'Piano roll tools' });
    const btn = (label: string, title: string, on: () => void) => {
      const b = mk('button', { class: 'btn small', type: 'button', title }, label) as HTMLButtonElement;
      b.addEventListener('click', on);
      return b;
    };
    this.toolBtns = {
      select: btn('Select', 'Select and move notes', () => this.setTool('select')),
      draw: btn('Draw', 'Draw notes (or hold Alt)', () => this.setTool('draw')),
    };
    this.gridSel = mk('select', { 'aria-label': 'Grid', title: 'Snap to grid (hold Shift to place freely)' }) as HTMLSelectElement;
    for (const [v, l] of GRIDS) this.gridSel.append(new Option(l, v, v === this.grid, v === this.grid));
    this.gridSel.addEventListener('change', () => (this.grid = this.gridSel.value));
    const gridLbl = mk('label', { class: 'lbl' }, 'Grid ');
    gridLbl.append(this.gridSel);
    this.overlayChk = mk('input', { type: 'checkbox', 'aria-label': 'Show original' }) as HTMLInputElement;
    this.overlayChk.addEventListener('change', () => {
      this.overlay = this.overlayChk.checked;
      this.draw();
    });
    const ovl = mk('label', { class: 'chk', title: 'Original notes faint underneath, changed notes outlined' });
    ovl.append(this.overlayChk, ' Show original');
    tools.append(
      this.toolBtns.select, this.toolBtns.draw, gridLbl,
      btn('−', 'Zoom out (Ctrl+wheel)', () => this.zoom(1 / 1.5)), btn('+', 'Zoom in (Ctrl+wheel)', () => this.zoom(1.5)), btn('Fit', 'Fit the whole file', () => this.fit()),
      ovl,
    );
    tools.querySelectorAll('button').forEach((b) => b.setAttribute('aria-label', b.title.split(' (')[0]));
    this.toolBtns.select.setAttribute('aria-label', 'Select tool');
    this.toolBtns.draw.setAttribute('aria-label', 'Draw tool');
    const area = mk('div', { class: 'rollarea' });
    this.canvas = mk('canvas', { id: 'roll', 'aria-hidden': 'true' }) as HTMLCanvasElement;
    this.scroller = mk('div', { class: 'rollscroll', tabindex: '0', role: 'application', 'aria-label': 'Piano roll editor', 'aria-roledescription': 'piano roll' });
    this.spacer = mk('div', { class: 'rollspacer' });
    this.scroller.append(this.spacer);
    area.append(this.canvas, this.scroller);
    this.status = mk('p', { class: 'rollstatus lbl', role: 'status', 'aria-live': 'polite', 'aria-label': 'Selection' });
    this.el.append(tools, area, this.status);
    this.setTool('select');
    this.status.textContent = 'Click a note to select it; drag to select several. Alt or Draw adds notes. Click the bar ruler to move the playhead; drag along it to loop.';

    this.scroller.addEventListener('scroll', () => this.draw());
    this.scroller.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    this.scroller.addEventListener('pointerdown', (e) => this.onDown(e));
    this.scroller.addEventListener('pointermove', (e) => this.onMove(e));
    this.scroller.addEventListener('pointerup', (e) => this.onUp(e));
    this.scroller.addEventListener('pointercancel', () => {
      // A cancelled ruler drag leaves the loop as it was, not half-dragged and out of step with playback.
      if (this.drag?.kind === 'ruler') this.loop = this.drag.before;
      this.drag = null;
      this.draw();
    });
    new ResizeObserver(() => this.layout()).observe(area);
  }

  setTool(t: 'select' | 'draw') {
    this.tool = t;
    for (const [k, b] of Object.entries(this.toolBtns)) {
      b.classList.toggle('on', k === t);
      b.setAttribute('aria-pressed', String(k === t));
    }
    this.scroller.classList.toggle('drawing', t === 'draw');
  }

  focus() {
    this.scroller.focus({ preventScroll: true });
  }

  get focused(): boolean {
    return document.activeElement === this.scroller;
  }

  // ── data ──

  setData(d: RollData) {
    this.data = d;
    this.lanes = buildLanes(d.notes, d.trackNames);
    this.bars = barsOf(d.meters, d.ppq, d.length);
    this.byKey = new Map(d.notes.map((n) => [keyOf(n), n]));
    this.ghostKeys = new Set((d.ghost ?? []).map((n) => `${n.track}:${n.ch}:${n.pitch}:${n.start}:${n.end}:${n.vel}`));
    for (const k of [...this.selected]) if (!this.byKey.has(k)) this.selected.delete(k);
    if (!this.fitted) {
      this.fitted = true;
      requestAnimationFrame(() => this.fit(true));
    }
    this.layout();
  }

  /** Selects the notes matching targets (after an edit made new note addresses). */
  selectTargets(ts: Target[]) {
    const want = new Map<string, number>();
    for (const t of ts) {
      const k = `${t.track}:${t.ch}:${t.pitch}:${t.start}:${t.end}`;
      want.set(k, (want.get(k) ?? 0) + 1);
    }
    this.selected.clear();
    for (const n of this.data.notes) {
      const k = `${n.track}:${n.ch}:${n.pitch}:${n.start}:${n.end}`;
      const c = want.get(k);
      if (c) {
        this.selected.add(keyOf(n));
        want.set(k, c - 1);
      }
    }
    this.selChanged();
  }

  selectedNotes(): Note[] {
    const out: Note[] = [];
    for (const k of this.selected) {
      const n = this.byKey.get(k);
      if (n) out.push(n);
    }
    return out;
  }

  /** Tick range covered by the selection, or null. */
  selectionRange(): [number, number] | null {
    const ns = this.selectedNotes();
    if (!ns.length) return null;
    return [Math.min(...ns.map((n) => n.start)), Math.max(...ns.map((n) => n.end))];
  }

  /** Which loop edge is under x on the ruler, if any. */
  private loopEdgeAt(x: number): 0 | 1 | null {
    if (!this.loop) return null;
    if (Math.abs(x - this.x(this.loop[0])) <= 6) return 0;
    if (Math.abs(x - this.x(this.loop[1])) <= 6) return 1;
    return null;
  }

  /** The bar line nearest to x, so loop edges always sit on bar lines. */
  private barEdgeAt(x: number): number {
    const t = this.tickAt(x);
    let best = 0;
    for (const b of this.bars) {
      for (const edge of [b.tick, b.tick + b.len]) if (Math.abs(edge - t) < Math.abs(best - t)) best = edge;
      if (b.tick > t + b.len) break;
    }
    return best;
  }

  barRange(range: [number, number]): [number, number] {
    const a = this.barTick(range[0]);
    const lastBar = this.bars.length ? this.bars[this.bars.length - 1] : null;
    let b = range[1];
    for (const bar of this.bars) if (bar.tick < range[1]) b = bar.tick + bar.len;
    return [a, lastBar ? Math.max(b, a + 1) : b];
  }

  private barTick(tick: number): number {
    let t = 0;
    for (const b of this.bars) if (b.tick <= tick) t = b.tick;
    return t;
  }

  /** Screen centre of a note (relative to the roll's scroll area) for tests and tools. */
  noteCenter(i: number): { x: number; y: number; key: string } | null {
    const n = [...this.data.notes].sort((a, b) => a.start - b.start || b.pitch - a.pitch)[i];
    if (!n) return null;
    const r = this.noteRect(n);
    if (!r) return null;
    const box = this.scroller.getBoundingClientRect();
    return { x: box.left + r.x + Math.min(r.w / 2, 6), y: box.top + r.y + r.h / 2, key: keyOf(n) };
  }

  // ── geometry ──

  private get ppt() {
    return this.ppb / this.data.ppq;
  }
  private get sx() {
    return this.scroller.scrollLeft;
  }
  private get sy() {
    return this.scroller.scrollTop;
  }
  private get w() {
    return this.scroller.clientWidth;
  }
  private get h() {
    return this.scroller.clientHeight;
  }
  private x(tick: number) {
    return LABEL_W + tick * this.ppt - this.sx;
  }
  private tickAt(x: number) {
    return (x - LABEL_W + this.sx) / this.ppt;
  }
  private get endTick() {
    const last = this.bars[this.bars.length - 1];
    return last ? last.tick + last.len : this.data.length;
  }
  private get lanesH() {
    const l = this.lanes[this.lanes.length - 1];
    return l ? l.y + l.height : 0;
  }
  private laneTop(l: Lane) {
    return RULER_H + l.y - this.sy;
  }
  private rowY(l: Lane, row: number) {
    return this.laneTop(l) + HEADER_H + row * l.rowH;
  }
  private laneAt(y: number): Lane | null {
    const cy = y - RULER_H + this.sy;
    for (const l of this.lanes) if (cy >= l.y && cy < l.y + l.height) return l;
    return null;
  }
  /** Pitch of the row under y in a lane, clamped to the lane's rows. */
  private pitchAt(l: Lane, y: number): number {
    const row = Math.floor((y - this.laneTop(l) - HEADER_H) / l.rowH);
    return l.rows[Math.max(0, Math.min(l.rows.length - 1, row))];
  }
  private noteRect(n: Note, dt = 0, dp = 0, end?: number): { x: number; y: number; w: number; h: number } | null {
    const l = this.laneOf(n);
    if (!l) return null;
    const row = l.rowOf.get(Math.max(0, Math.min(127, n.pitch + dp)));
    const r = row ?? (l.drum ? -1 : Math.max(0, Math.min(l.rows.length - 1, l.rows[0] - (n.pitch + dp))));
    if (r < 0) return null;
    const x0 = this.x(n.start + dt);
    const x1 = this.x(end ?? n.end + dt);
    return { x: x0, y: this.rowY(l, r) + 1, w: Math.max(3, x1 - x0 - 1), h: l.rowH - 1 };
  }
  private laneOf(n: Note): Lane | undefined {
    return this.lanes.find((l) => l.track === n.track && l.ch === n.ch);
  }
  private noteAt(x: number, y: number): Note | null {
    const l = this.laneAt(y);
    if (!l || y - this.laneTop(l) < HEADER_H) return null;
    const p = this.pitchAt(l, y);
    const t0 = this.tickAt(x - 4);
    let hit: Note | null = null;
    for (let i = firstVisible(l, t0); i < l.notes.length; i++) {
      const n = l.notes[i];
      if (this.x(n.start) > x) break;
      if (n.pitch !== p) continue;
      if (x <= Math.max(this.x(n.end), this.x(n.start) + 4)) hit = n;
    }
    return hit;
  }
  private get step() {
    return gridTicks(this.grid, this.data.ppq);
  }
  private velAt(y: number) {
    const top = this.h - VEL_H + 6;
    return Math.max(1, Math.min(127, Math.round((1 - (y - top) / (VEL_H - 10)) * 127)));
  }

  // ── view ──

  layout() {
    const cw = LABEL_W + this.endTick * this.ppt + 40;
    this.spacer.style.width = `${Math.ceil(cw)}px`;
    this.spacer.style.height = `${RULER_H + this.lanesH + VEL_H}px`;
    this.draw();
  }

  zoom(f: number, atX = LABEL_W + (this.w - LABEL_W) / 2) {
    const tick = this.tickAt(atX);
    this.ppb = Math.max(MIN_PPB, Math.min(MAX_PPB, this.ppb * f));
    this.layout();
    this.scroller.scrollLeft = Math.max(0, tick * this.ppt - (atX - LABEL_W));
    this.draw();
  }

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
    const x = this.x(this.playhead);
    if (x < LABEL_W || x > this.w - 24) this.scroller.scrollLeft = Math.max(0, this.playhead * this.ppt - 24);
  }

  private selChanged() {
    const ns = this.selectedNotes();
    let text = '';
    if (ns.length === 1) {
      const n = ns[0];
      text = `1 note selected: ${n.ch === 9 ? drumName(n.pitch) : noteName(n.pitch)}, ${bbt(this.bars, n.start)}, velocity ${n.vel}`;
    } else if (ns.length) text = `${ns.length} notes selected`;
    else text = 'Click a note to select it; drag to select several. Alt or Draw adds notes. Click the bar ruler to move the playhead; drag along it to loop.';
    this.status.textContent = text;
    this.el.dataset.selected = String(ns.length);
    this.host.selectionChanged();
    this.draw();
  }

  draw() {
    const cv = this.canvas;
    const w = this.w;
    const h = this.h;
    if (!w || !h) return;
    const t0 = performance.now();
    const dpr = window.devicePixelRatio || 1;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
      cv.style.width = `${w}px`;
      cv.style.height = `${h}px`;
    }
    const c = this.colors;
    if (!c.text) for (const k of ['frame-0', 'frame-1', 'frame-2', 'line', 'text', 'text-dim', 'accent', 'focus', 'font-ui', 'font-num']) c[k.replace('-', '')] = css(`--${k}`);
    const g = cv.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = c.frame0;
    g.fillRect(0, 0, w, h);
    const noteBottom = h - VEL_H;
    const gridBottom = Math.min(noteBottom, RULER_H + this.lanesH - this.sy);
    const tA = Math.max(0, this.tickAt(LABEL_W));
    const tB = this.tickAt(w);
    const endX = this.x(this.endTick);

    // lanes: header strips and black-key rows
    g.save();
    g.beginPath();
    g.rect(LABEL_W, RULER_H, w - LABEL_W, noteBottom - RULER_H);
    g.clip();
    for (const l of this.lanes) {
      const top = this.laneTop(l);
      if (top > noteBottom || top + l.height < RULER_H) continue;
      g.fillStyle = c.frame1;
      g.fillRect(LABEL_W, top, w, HEADER_H);
      if (!l.drum)
        for (let r = 0; r < l.rows.length; r++)
          if (isBlackKey(l.rows[r])) {
            g.fillStyle = c.frame1;
            g.globalAlpha = 0.55;
            g.fillRect(LABEL_W, this.rowY(l, r), Math.min(w, endX) - LABEL_W, l.rowH);
            g.globalAlpha = 1;
          }
      if (l.drum)
        for (let r = 1; r < l.rows.length; r++) {
          g.fillStyle = c.line;
          g.globalAlpha = 0.35;
          g.fillRect(LABEL_W, this.rowY(l, r), Math.min(w, endX) - LABEL_W, 1);
          g.globalAlpha = 1;
        }
      g.fillStyle = c.line;
      g.fillRect(LABEL_W, top + l.height - 1, w, 1);
    }
    // bar and beat lines, grid steps when there is room
    const step = this.step;
    for (const b of this.bars) {
      if (b.tick > tB) break;
      if (b.tick + b.len < tA) continue;
      const bx = Math.round(this.x(b.tick)) + 0.5;
      g.fillStyle = c.textdim;
      g.globalAlpha = 0.5;
      g.fillRect(bx, RULER_H, 1, gridBottom - RULER_H);
      g.fillStyle = c.line;
      for (let k = 1; k < b.beats; k++) {
        g.globalAlpha = 0.9;
        g.fillRect(Math.round(this.x(b.tick + k * b.beatLen)) + 0.5, RULER_H, 1, gridBottom - RULER_H);
      }
      if (step && step * this.ppt >= 10 && step < b.beatLen) {
        g.globalAlpha = 0.35;
        for (let t = b.tick + step; t < b.tick + b.len - 1; t += step) if (Math.abs((t - b.tick) % b.beatLen) > 1) g.fillRect(Math.round(this.x(t)) + 0.5, RULER_H, 1, gridBottom - RULER_H);
      }
      g.globalAlpha = 1;
    }
    if (endX < w) {
      g.fillStyle = c.frame1;
      g.fillRect(endX, RULER_H, w - endX, noteBottom - RULER_H);
    }
    if (this.loop) {
      g.fillStyle = c.text;
      g.globalAlpha = 0.05;
      g.fillRect(this.x(this.loop[0]), RULER_H, this.x(this.loop[1]) - this.x(this.loop[0]), noteBottom - RULER_H);
      g.globalAlpha = 0.5;
      g.fillStyle = c.focus;
      g.fillRect(Math.round(this.x(this.loop[0])) - 1, RULER_H, 1, noteBottom - RULER_H);
      g.fillRect(Math.round(this.x(this.loop[1])), RULER_H, 1, noteBottom - RULER_H);
      g.globalAlpha = 1;
    }
    // original underneath
    if (this.overlay && this.data.ghost) {
      g.fillStyle = c.textdim;
      g.globalAlpha = 0.25;
      for (const n of this.data.ghost) {
        if (n.end < tA || n.start > tB) continue;
        const r = this.noteRect(n);
        if (r && r.y < noteBottom && r.y + r.h > RULER_H) g.fillRect(r.x, r.y, r.w, r.h);
      }
      g.globalAlpha = 1;
    }
    // notes
    const d = this.drag;
    const moving = d && (d.kind === 'move' || d.kind === 'resize') && d.moved;
    for (const l of this.lanes) {
      const top = this.laneTop(l);
      if (top > noteBottom || top + l.height < RULER_H) continue;
      for (let i = firstVisible(l, tA); i < l.notes.length; i++) {
        const n = l.notes[i];
        if (n.start > tB) break;
        if (n.end < tA) continue;
        const r = this.noteRect(n);
        if (!r) continue;
        const sel = this.selected.has(keyOf(n));
        g.globalAlpha = moving && sel ? 0.25 : 0.45 + (n.vel / 127) * 0.55;
        g.fillStyle = sel ? c.accent : c.text;
        g.fillRect(r.x, r.y, r.w, r.h);
        if (this.overlay && this.data.ghost && !this.ghostKeys.has(`${n.track}:${n.ch}:${n.pitch}:${n.start}:${n.end}:${n.vel}`)) {
          g.globalAlpha = 1;
          g.strokeStyle = c.focus;
          g.strokeRect(r.x - 0.5, r.y - 0.5, r.w + 1, r.h + 1);
        }
      }
    }
    g.globalAlpha = 1;
    if (d && moving) {
      g.fillStyle = c.accent;
      for (const n of this.selectedNotes()) {
        const r = d.kind === 'move' ? this.noteRect(n, d.dt, d.dp) : this.noteRect(n, 0, 0, Math.max(n.start + (this.step || 1), n.end + d.dEnd));
        if (r) g.fillRect(r.x, r.y, r.w, r.h);
      }
    }
    if (d?.kind === 'draw') {
      const r = this.noteRect({ track: d.lane.track, ch: d.lane.ch, pitch: d.pitch, vel: 100, start: d.start, end: d.end, on: [-1, -1] });
      if (r) {
        g.fillStyle = c.accent;
        g.fillRect(r.x, r.y, r.w, r.h);
      }
    }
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
      const top = this.laneTop(l);
      if (top > noteBottom || top + l.height < RULER_H) continue;
      g.fillStyle = c.text;
      g.font = `600 12px ${c.fontui}`;
      g.fillText(fitText(g, l.name, LABEL_W - 12), 6, top + 13);
      g.font = `${l.drum ? 11 : 10}px ${l.drum ? c.fontui : c.fontnum}`;
      for (let r = 0; r < l.rows.length; r++) {
        const p = l.rows[r];
        const y = this.rowY(l, r);
        if (y + l.rowH < RULER_H || y > noteBottom) continue;
        if (!l.drum && isBlackKey(p)) {
          g.fillStyle = c.frame0;
          g.fillRect(LABEL_W - 28, y, 28, l.rowH);
        }
        const label = l.drum ? drumName(p) : p % 12 === 0 || l.rowH >= 12 ? noteName(p) : '';
        if (label) {
          g.fillStyle = l.drum ? c.text : c.textdim;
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
      // The loop as a band with a marker at each end, which can be dragged.
      const [la, lb] = [this.x(this.loop[0]), this.x(this.loop[1])];
      g.fillStyle = c.focus; // not the playhead's colour, so the two never look alike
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
    g.font = `11px ${c.fontnum}`;
    let lastLabel = -1e9;
    for (const b of this.bars) {
      if (b.tick > tB) break;
      const bx = this.x(b.tick);
      if (b.tick + b.len < tA || bx - lastLabel < 28) continue;
      lastLabel = bx;
      g.fillStyle = c.textdim;
      g.fillRect(Math.round(bx), 4, 1, RULER_H - 5);
      g.fillStyle = c.text;
      g.fillText(String(b.n), bx + 3, 13);
    }
    g.restore();
    g.fillStyle = c.textdim;
    g.font = `11px ${c.fontui}`;
    g.fillText('Bar', 6, 13);

    // velocity lane
    const vt = noteBottom;
    g.fillStyle = c.frame1;
    g.fillRect(0, vt, w, VEL_H);
    g.fillStyle = c.line;
    g.fillRect(0, vt, w, 1);
    g.fillStyle = c.textdim;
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
        const sel = this.selected.has(keyOf(n));
        const v = d?.kind === 'velbar' && d.note === n ? d.vel : n.vel;
        const bh = (v / 127) * vh;
        g.fillStyle = sel ? c.accent : c.textdim;
        g.fillRect(Math.round(this.x(n.start)), base - bh, 3, bh);
      }
    if (d?.kind === 'velline') {
      g.strokeStyle = c.focus;
      g.beginPath();
      g.moveTo(d.x0, base - (d.v0 / 127) * vh);
      g.lineTo(d.x1, base - (d.v1 / 127) * vh);
      g.stroke();
    }
    g.restore();

    // playhead
    const px = this.x(this.playhead);
    if (px >= LABEL_W && px <= w && (this.playing || this.playhead > 0)) {
      g.fillStyle = c.accent;
      g.fillRect(Math.round(px), 0, 2, h);
    }
    this.lastDrawMs = performance.now() - t0;
    this.el.dataset.drawMs = this.lastDrawMs.toFixed(1);
  }

  // ── pointer ──

  private local(e: PointerEvent | WheelEvent) {
    const r = this.scroller.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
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
    const ppq = this.data.ppq;
    e.preventDefault();
    this.scroller.setPointerCapture(e.pointerId);
    if (y < RULER_H) {
      this.drag = { kind: 'ruler', x0: x, edge: this.loopEdgeAt(x), moved: false, shift: e.shiftKey, before: this.loop };
      return;
    }
    if (y > this.h - VEL_H) {
      const t = this.tickAt(x);
      let best: Note | null = null;
      let bd = 5;
      for (const l of this.lanes)
        for (let i = firstVisible(l, t - 10 / this.ppt); i < l.notes.length; i++) {
          const n = l.notes[i];
          const dx = Math.abs(this.x(n.start) + 1.5 - x);
          if (n.start > t + 10 / this.ppt) break;
          if (dx < bd || (dx === bd && this.selected.has(keyOf(n)))) {
            best = n;
            bd = dx;
          }
        }
      this.drag = best ? { kind: 'velbar', note: best, vel: this.velAt(y) } : { kind: 'velline', x0: x, v0: this.velAt(y), x1: x, v1: this.velAt(y) };
      this.draw();
      return;
    }
    if (x < LABEL_W) {
      const l = this.laneAt(y);
      if (!l) return;
      const ns = y - this.laneTop(l) < HEADER_H ? l.notes : l.notes.filter((n) => n.pitch === this.pitchAt(l, y));
      if (!e.shiftKey) this.selected.clear();
      for (const n of ns) this.selected.add(keyOf(n));
      this.selChanged();
      return;
    }
    const hit = this.noteAt(x, y);
    const drawing = this.tool === 'draw' || e.altKey;
    if (hit && drawing && hit.ch === 9) {
      // Drum lanes work like a step grid: drawing on a hit removes it.
      this.selected.delete(keyOf(hit));
      this.host.edit([{ t: 'del', n: hit.on }], 'Delete note', []);
      return;
    }
    if (hit) {
      const k = keyOf(hit);
      if (e.shiftKey) {
        if (this.selected.has(k)) {
          this.selected.delete(k);
          this.selChanged();
          return;
        }
        this.selected.add(k);
      } else if (!this.selected.has(k)) {
        this.selected.clear();
        this.selected.add(k);
      }
      this.selChanged();
      const r = this.noteRect(hit);
      this.drag = r && r.w >= 10 && x >= r.x + r.w - 5 ? { kind: 'resize', anchor: hit, x0: x, dEnd: 0, moved: false } : { kind: 'move', anchor: hit, x0: x, y0: y, dt: 0, dp: 0, moved: false };
      return;
    }
    const l = this.laneAt(y);
    if (drawing && l && y - this.laneTop(l) >= HEADER_H) {
      const step = this.step || ppq / 4;
      const raw = this.tickAt(x);
      const start = Math.max(0, e.shiftKey || !this.step ? Math.round(raw) : Math.floor(raw / step) * step);
      this.drag = { kind: 'draw', lane: l, pitch: this.pitchAt(l, y), start, end: start + step };
      this.draw();
      return;
    }
    this.drag = { kind: 'box', x0: x, y0: y, x1: x, y1: y, add: e.shiftKey ? new Set(this.selected) : new Set() };
    if (!e.shiftKey && this.selected.size) {
      this.selected.clear();
      this.selChanged();
    }
  }

  private onMove(e: PointerEvent) {
    const d = this.drag;
    const { x, y } = this.local(e);
    if (!d) {
      // Show what the ruler does before it is used.
      this.scroller.style.cursor = y < RULER_H && x > LABEL_W ? (this.loopEdgeAt(x) !== null ? 'ew-resize' : 'pointer') : '';
      return;
    }
    const free = e.shiftKey || !this.step;
    if (d.kind === 'ruler') {
      if (!d.moved && Math.abs(x - d.x0) < 4) return;
      d.moved = true;
      if (d.edge !== null && this.loop) {
        const t = this.barEdgeAt(x);
        const other = this.loop[1 - d.edge];
        // An edge dragged past the other one swaps roles, so the loop never turns inside out.
        this.loop = t === other ? this.loop : [Math.min(t, other), Math.max(t, other)];
        if (t !== other) d.edge = t < other ? 0 : 1;
      } else {
        const [a, b] = [this.tickAt(Math.min(d.x0, x)), this.tickAt(Math.max(d.x0, x))];
        this.loop = this.barRange([Math.max(0, a), Math.max(0, b)]);
      }
      this.draw();
      return;
    }
    if (d.kind === 'move') {
      if (!d.moved && Math.abs(x - d.x0) < 3 && Math.abs(y - d.y0) < 3) return;
      d.moved = true;
      const raw = d.anchor.start + (x - d.x0) / this.ppt;
      let dt = (free ? Math.round(raw) : snapTo(raw, this.step)) - d.anchor.start;
      const minStart = Math.min(...this.selectedNotes().map((n) => n.start));
      dt = Math.max(dt, -minStart);
      const l = this.laneOf(d.anchor)!;
      const p = this.pitchAt(l, y);
      d.dt = dt;
      d.dp = l.drum && !l.rowOf.has(d.anchor.pitch + (p - d.anchor.pitch)) ? 0 : p - d.anchor.pitch;
    } else if (d.kind === 'resize') {
      d.moved = d.moved || Math.abs(x - d.x0) >= 2;
      const raw = d.anchor.end + (x - d.x0) / this.ppt;
      d.dEnd = (free ? Math.round(raw) : snapTo(raw, this.step)) - d.anchor.end;
    } else if (d.kind === 'draw') {
      const raw = this.tickAt(x);
      const step = this.step || this.data.ppq / 4;
      d.end = Math.max(d.start + (free ? 1 : step), free ? Math.round(raw) : Math.ceil(raw / step) * step);
    } else if (d.kind === 'box') {
      d.x1 = x;
      d.y1 = y;
    } else if (d.kind === 'velbar') d.vel = this.velAt(y);
    else {
      d.x1 = x;
      d.v1 = this.velAt(y);
    }
    this.draw();
  }

  private onUp(e: PointerEvent) {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    if (this.scroller.hasPointerCapture(e.pointerId)) this.scroller.releasePointerCapture(e.pointerId);
    if (d.kind === 'ruler') {
      if (d.moved && this.loop) this.host.setLoop(this.loop);
      else this.host.seek(Math.max(0, d.shift ? Math.round(this.tickAt(d.x0)) : snapTo(this.tickAt(d.x0), this.step)));
      return;
    }
    const sel = this.selectedNotes();
    if (d.kind === 'move' && d.moved && (d.dt || d.dp)) {
      this.host.edit(sel.map((n) => ({ t: 'move', n: n.on, dt: d.dt, dp: d.dp })), sel.length === 1 ? 'Move note' : `Move ${sel.length} notes`, sel.map((n) => ({ ...tgt(n), start: n.start + d.dt, end: n.end + d.dt, pitch: n.pitch + d.dp })));
      return;
    }
    if (d.kind === 'resize' && d.moved && d.dEnd) {
      const min = this.step || 1;
      const ends = sel.map((n) => Math.max(n.start + min, n.end + d.dEnd));
      this.host.edit(sel.map((n, i) => ({ t: 'resize', n: n.on, end: ends[i] })), sel.length === 1 ? 'Resize note' : `Resize ${sel.length} notes`, sel.map((n, i) => ({ ...tgt(n), end: ends[i] })));
      return;
    }
    if (d.kind === 'draw') {
      const t: Target = { track: d.lane.track, ch: d.lane.ch, pitch: d.pitch, start: d.start, end: d.end };
      this.host.edit([{ t: 'add', ...t, vel: 100 }], 'Add note', [t]);
      return;
    }
    if (d.kind === 'box') {
      const [xa, xb] = [Math.min(d.x0, d.x1), Math.max(d.x0, d.x1)];
      const [ya, yb] = [Math.min(d.y0, d.y1), Math.max(d.y0, d.y1)];
      this.selected = d.add;
      if (xb - xa > 2 || yb - ya > 2) {
        const ta = this.tickAt(xa);
        const tb = this.tickAt(xb);
        for (const l of this.lanes)
          for (let i = firstVisible(l, ta); i < l.notes.length; i++) {
            const n = l.notes[i];
            if (n.start > tb) break;
            if (n.end < ta) continue;
            const r = this.noteRect(n);
            if (r && r.x <= xb && r.x + r.w >= xa && r.y <= yb && r.y + r.h >= ya) this.selected.add(keyOf(n));
          }
      }
      this.selChanged();
      return;
    }
    if (d.kind === 'velbar') {
      if (d.vel !== d.note.vel) this.host.edit([{ t: 'vel', n: d.note.on, vel: d.vel }], 'Change velocity', [tgt(d.note)].concat(sel.filter((n) => n !== d.note).map(tgt)));
      return;
    }
    if (d.kind === 'velline') {
      const [xa, xb] = d.x0 <= d.x1 ? [d.x0, d.x1] : [d.x1, d.x0];
      if (xb - xa < 3) return this.draw();
      const pool = sel.length ? sel : this.data.notes;
      const hits = pool.filter((n) => {
        const nx = this.x(n.start);
        return nx >= xa && nx <= xb;
      });
      if (!hits.length) return this.draw();
      const at = (nx: number) => Math.round(d.v0 + ((d.v1 - d.v0) * (nx - d.x0)) / (d.x1 - d.x0 || 1));
      this.host.edit(hits.map((n) => ({ t: 'vel', n: n.on, vel: Math.max(1, Math.min(127, at(this.x(n.start)))) })), `Draw velocity over ${hits.length} notes`, sel.map(tgt));
      return;
    }
    this.draw();
  }

  // ── keyboard ──

  /** Handles a key while the roll has focus; returns true when the key was used. */
  key(e: KeyboardEvent): boolean {
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key;
    const sel = this.selectedNotes();
    const ppq = this.data.ppq;
    const step = this.step || ppq / 4;
    if (mod && k.toLowerCase() === 'a') {
      this.selected = new Set(this.data.notes.map(keyOf));
      this.selChanged();
      return true;
    }
    if (k === 'Escape') {
      this.selected.clear();
      this.selChanged();
      return true;
    }
    if (mod && k.toLowerCase() === 'c') {
      this.copy(sel);
      return true;
    }
    if (mod && k.toLowerCase() === 'v') {
      this.paste(snapTo(this.playhead, this.step));
      return true;
    }
    if (mod && k.toLowerCase() === 'd') {
      if (!sel.length) return true;
      const end = Math.max(...sel.map((n) => n.end));
      this.copy(sel);
      this.paste(this.step ? Math.ceil(end / this.step - 1e-9) * this.step : end, 'Duplicate');
      return true;
    }
    if (!sel.length) return false;
    if (k === 'Delete' || k === 'Backspace') {
      this.selected.clear();
      this.host.edit(sel.map((n) => ({ t: 'del', n: n.on })), sel.length === 1 ? 'Delete note' : `Delete ${sel.length} notes`, []);
      return true;
    }
    const arrows: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: 1, ArrowDown: -1 };
    if (!(k in arrows)) return false;
    const dir = arrows[k];
    const vertical = k === 'ArrowUp' || k === 'ArrowDown';
    if (vertical && e.altKey) this.nudgeBy('vel', dir * (e.shiftKey ? 10 : 1));
    else if (vertical) this.nudgeBy('pitch', dir * (mod ? 12 : 1));
    else if (e.shiftKey) this.nudgeBy('len', dir * step);
    else this.nudgeBy('time', dir * step);
    return true;
  }

  private nudgeBy(kind: string, by: number) {
    const now = performance.now();
    const nd = this.nudge;
    const merge = nd && nd.kind === kind && now - nd.at < 1500 && this.host.token() === nd.token ? nd : null;
    const base = merge ? merge.base : this.selectedNotes();
    const total = (merge ? merge.total : 0) + by;
    let edits: Edit[];
    let targets: Target[];
    let label: string;
    const many = base.length === 1 ? 'note' : `${base.length} notes`;
    if (kind === 'vel') {
      const vels = base.map((n) => Math.max(1, Math.min(127, n.vel + total)));
      edits = base.map((n, i) => ({ t: 'vel', n: n.on, vel: vels[i] }));
      targets = base.map(tgt);
      label = `Velocity ${total > 0 ? '+' : ''}${total}`;
    } else if (kind === 'pitch') {
      edits = base.map((n) => ({ t: 'move', n: n.on, dt: 0, dp: total }));
      targets = base.map((n) => ({ ...tgt(n), pitch: Math.max(0, Math.min(127, n.pitch + total)) }));
      label = `Move ${many} ${total > 0 ? 'up' : 'down'} ${Math.abs(total)} semitone${Math.abs(total) === 1 ? '' : 's'}`;
    } else if (kind === 'len') {
      const min = this.step || 1;
      const ends = base.map((n) => Math.max(n.start + min, n.end + total));
      edits = base.map((n, i) => ({ t: 'resize', n: n.on, end: ends[i] }));
      targets = base.map((n, i) => ({ ...tgt(n), end: ends[i] }));
      label = `Change length of ${many}`;
    } else {
      const minStart = Math.min(...base.map((n) => n.start));
      const dt = Math.max(total, -minStart);
      edits = base.map((n) => ({ t: 'move', n: n.on, dt, dp: 0 }));
      targets = base.map((n) => ({ ...tgt(n), start: n.start + dt, end: n.end + dt }));
      label = `Move ${many} ${dt < 0 ? 'earlier' : 'later'}`;
    }
    const token = this.host.edit(edits, label, targets, merge ? merge.token : undefined);
    this.nudge = { kind, base, total, token, at: now };
  }

  private copy(sel: Note[]) {
    if (!sel.length) return;
    const t0 = Math.min(...sel.map((n) => n.start));
    this.clip = sel.map((n) => ({ track: n.track, ch: n.ch, pitch: n.pitch, vel: n.vel, dt: n.start - t0, len: n.end - n.start }));
  }

  private paste(at: number, label = 'Paste') {
    if (!this.clip.length) return;
    const ts = this.clip.map((c) => ({ track: c.track, ch: c.ch, pitch: c.pitch, start: at + c.dt, end: at + c.dt + c.len }));
    this.host.edit(ts.map((t, i) => ({ t: 'add', ...t, vel: this.clip[i].vel })), `${label} ${ts.length === 1 ? '1 note' : `${ts.length} notes`}`, ts);
  }
}

const tgt = (n: Note): Target => ({ track: n.track, ch: n.ch, pitch: n.pitch, start: n.start, end: n.end });

function fitText(g: CanvasRenderingContext2D, s: string, max: number): string {
  if (g.measureText(s).width <= max) return s;
  let t = s;
  while (t.length > 1 && g.measureText(`${t}…`).width > max) t = t.slice(0, -1);
  return `${t}…`;
}
