/**
 * Canvas charts (Timing §9): offset over time with a rolling median, and a histogram with a log count axis.
 * Colours come from the design tokens; 30 minutes of clock (about 86,000 points) draws in one pass.
 */
import { h } from '@miditools/ui';

export type ChartKind = 'offset' | 'histogram';

export interface ChartSpec {
  kind: ChartKind;
  /** offset: [x ms since start, y]; histogram: only y is used. */
  points: readonly (readonly [number, number])[];
  /** Axis label of the measured value, e.g. "offset (ms)". */
  yLabel: string;
}

const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** Median per time bin: the rolling median line, cheap enough to redraw live several times a second. */
export function binnedMedian(points: readonly (readonly [number, number])[], bins: number): [number, number][] {
  if (points.length === 0) return [];
  let x0 = Infinity;
  let x1 = -Infinity;
  for (const [x] of points) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
  }
  const width = (x1 - x0) / bins || 1;
  const buckets: number[][] = Array.from({ length: bins }, () => []);
  for (const [x, y] of points) buckets[Math.min(bins - 1, Math.floor((x - x0) / width))]!.push(y);
  const out: [number, number][] = [];
  buckets.forEach((b, i) => {
    if (b.length === 0) return;
    b.sort((a, c) => a - c);
    const m = b.length % 2 ? b[(b.length - 1) / 2]! : (b[b.length / 2 - 1]! + b[b.length / 2]!) / 2;
    out.push([x0 + (i + 0.5) * width, m]);
  });
  return out;
}

export interface Bin {
  from: number;
  to: number;
  count: number;
}

/** Equal-width bins over the values; about 40 bins, fewer for few values. */
export function histogram(values: readonly number[], maxBins = 40): Bin[] {
  if (values.length === 0) return [];
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  const n = Math.max(1, Math.min(maxBins, Math.ceil(Math.sqrt(values.length))));
  const width = (hi - lo) / n || 1;
  const bins: Bin[] = Array.from({ length: n }, (_, i) => ({ from: lo + i * width, to: lo + (i + 1) * width, count: 0 }));
  for (const v of values) bins[Math.min(n - 1, Math.floor((v - lo) / width))]!.count++;
  return bins;
}

/** A tidy step for about `target` ticks across `span`. */
function niceStep(span: number, target: number): number {
  const raw = span / target || 1;
  const p = 10 ** Math.floor(Math.log10(raw));
  const f = raw / p;
  return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * p;
}

const fmtTick = (v: number, step: number) => {
  const d = step >= 1 ? 0 : Math.min(3, Math.ceil(-Math.log10(step)));
  return v.toFixed(d);
};

export class Chart {
  readonly canvas: HTMLCanvasElement;

  constructor(label: string, private height = 220) {
    this.canvas = h('canvas', { class: 'chart', role: 'img', 'aria-label': label, height });
  }

  draw(spec: ChartSpec): void {
    const c = this.canvas;
    const dpr = window.devicePixelRatio || 1;
    const cssW = c.clientWidth || 600;
    const cssH = this.height;
    if (c.width !== Math.round(cssW * dpr) || c.height !== Math.round(cssH * dpr)) {
      c.width = Math.round(cssW * dpr);
      c.height = Math.round(cssH * dpr);
    }
    const g = c.getContext('2d');
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, cssW, cssH);
    const font = token('--font-num') || 'monospace';
    g.font = `12px ${font}`;
    const colText = token('--text');
    const colDim = token('--text-dim');
    const colLine = token('--line');
    const pad = { l: 56, r: 12, t: 12, b: 36 };
    const w = cssW - pad.l - pad.r;
    const ht = cssH - pad.t - pad.b;

    if (spec.points.length === 0) {
      g.fillStyle = colDim;
      g.fillText('Waiting for data…', pad.l, pad.t + ht / 2);
      return;
    }

    if (spec.kind === 'offset') this.drawOffset(g, spec, { pad, w, ht, colText, colDim, colLine });
    else this.drawHistogram(g, spec, { pad, w, ht, colText, colDim, colLine });
  }

  private drawOffset(g: CanvasRenderingContext2D, spec: ChartSpec, a: Area): void {
    const pts = spec.points;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const [x, y] of pts) {
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
    if (y0 === y1) { y0 -= 1; y1 += 1; }
    const ySpan = y1 - y0;
    y0 -= ySpan * 0.05;
    y1 += ySpan * 0.05;
    if (x1 === x0) x1 = x0 + 1;
    const X = (x: number) => a.pad.l + ((x - x0) / (x1 - x0)) * a.w;
    const Y = (y: number) => a.pad.t + (1 - (y - y0) / (y1 - y0)) * a.ht;

    // Time axis in seconds.
    const sx = niceStep((x1 - x0) / 1000, 6);
    const sy = niceStep(y1 - y0, 4);
    this.grid(g, a, sy, y0, y1, Y, (v) => fmtTick(v, sy));
    g.fillStyle = a.colDim;
    g.textAlign = 'center';
    for (let s = Math.ceil(x0 / 1000 / sx) * sx; s <= x1 / 1000; s += sx) g.fillText(fmtTick(s, sx), X(s * 1000), a.pad.t + a.ht + 16);
    g.fillText('time (s)', a.pad.l + a.w / 2, a.pad.t + a.ht + 31);
    this.yTitle(g, a, spec.yLabel);

    g.fillStyle = a.colDim;
    for (const [x, y] of pts) g.fillRect(X(x) - 0.75, Y(y) - 0.75, 1.5, 1.5);

    // About 25 points per bin keeps the median line calm; at most one bin per 4 px.
    const med = binnedMedian(pts, Math.max(2, Math.min(Math.floor(a.w / 4), Math.floor(pts.length / 25))));
    g.strokeStyle = a.colText;
    g.lineWidth = 2;
    g.beginPath();
    med.forEach(([x, y], i) => (i ? g.lineTo(X(x), Y(y)) : g.moveTo(X(x), Y(y))));
    g.stroke();
  }

  private drawHistogram(g: CanvasRenderingContext2D, spec: ChartSpec, a: Area): void {
    const bins = histogram(spec.points.map((p) => p[1]));
    const maxCount = Math.max(...bins.map((b) => b.count));
    // Log count axis: one sample still shows, and the tail stays visible next to the peak.
    const top = Math.log10(maxCount + 1);
    const Y = (cnt: number) => a.pad.t + (1 - Math.log10(cnt + 1) / top) * a.ht;
    const lo = bins[0]!.from;
    const hi = bins[bins.length - 1]!.to;
    const X = (v: number) => a.pad.l + ((v - lo) / (hi - lo)) * a.w;

    g.strokeStyle = a.colLine;
    g.fillStyle = a.colDim;
    g.textAlign = 'right';
    g.lineWidth = 1;
    for (let p = 1; p <= maxCount; p *= 10) {
      const y = Math.round(Y(p)) + 0.5;
      g.beginPath();
      g.moveTo(a.pad.l, y);
      g.lineTo(a.pad.l + a.w, y);
      g.stroke();
      g.fillText(String(p), a.pad.l - 6, y + 4);
    }
    this.yTitle(g, a, 'count (log)');

    g.fillStyle = a.colText;
    for (const b of bins) {
      if (b.count === 0) continue;
      const x = X(b.from);
      const bw = Math.max(1, X(b.to) - x - 1);
      g.fillRect(x, Y(b.count), bw, a.pad.t + a.ht - Y(b.count));
    }

    const sx = niceStep(hi - lo, 6);
    g.fillStyle = a.colDim;
    g.textAlign = 'center';
    for (let v = Math.ceil(lo / sx) * sx; v <= hi; v += sx) g.fillText(fmtTick(v, sx), X(v), a.pad.t + a.ht + 16);
    g.fillText(spec.yLabel, a.pad.l + a.w / 2, a.pad.t + a.ht + 31);
  }

  private grid(g: CanvasRenderingContext2D, a: Area, step: number, y0: number, y1: number, Y: (v: number) => number, label: (v: number) => string) {
    g.strokeStyle = a.colLine;
    g.fillStyle = a.colDim;
    g.lineWidth = 1;
    g.textAlign = 'right';
    for (let v = Math.ceil(y0 / step) * step; v <= y1; v += step) {
      const y = Math.round(Y(v)) + 0.5;
      g.beginPath();
      g.moveTo(a.pad.l, y);
      g.lineTo(a.pad.l + a.w, y);
      g.stroke();
      g.fillText(label(Math.abs(v) < step / 1e6 ? 0 : v), a.pad.l - 6, y + 4);
    }
  }

  private yTitle(g: CanvasRenderingContext2D, a: Area, text: string) {
    g.save();
    g.fillStyle = a.colDim;
    g.textAlign = 'center';
    g.translate(12, a.pad.t + a.ht / 2);
    g.rotate(-Math.PI / 2);
    g.fillText(text, 0, 0);
    g.restore();
  }
}

interface Area {
  pad: { l: number; r: number; t: number; b: number };
  w: number;
  ht: number;
  colText: string;
  colDim: string;
  colLine: string;
}
