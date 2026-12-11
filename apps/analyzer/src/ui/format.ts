/** Display helpers: musician spellings, numbers, small SVG and table builders shared by the cards. */
import type { VerdictResult } from '@miditools/core';
import { h } from '@miditools/ui';
import type { KeyGuess } from '../engine';

/** ASCII chord symbol or numeral → ♯/♭ (`Bbm7b5` → `B♭m7♭5`, `bVII` → `♭VII`, `viio` → `vii°`). */
export function pretty(s: string): string {
  return s
    .replace(/#/g, '♯')
    .replace(/(?<=[A-G])b|b(?=[0-9IViv])/g, '♭')
    .replace(/(?<=[iv])o(?=7?$)/, '°');
}

const SHARP = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const FLAT = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];
const INTERVALS = ['1', '♭2', '2', '♭3', '3', '4', '♯4', '5', '♭6', '6', '♭7', '7'];

/** Flat keys spell with flats: a flat tonic, F major, and the minor-ish modes on C, F, G, D (their signatures have flats). */
function usesFlats(key: KeyGuess | null): boolean {
  if (!key) return false;
  if (key.tonic.includes('b')) return true;
  const flatMinor = ['C', 'F', 'G', 'D'];
  if (key.tonic === 'F') return key.majorMinor === 'major' || key.mode === 'lydian';
  return key.majorMinor === 'minor' && flatMinor.includes(key.tonic);
}

export function pcName(pc: number, key: KeyGuess | null): string {
  return (usesFlats(key) ? FLAT : SHARP)[((pc % 12) + 12) % 12];
}

export function noteName(pitch: number, key: KeyGuess | null): string {
  return `${pcName(pitch, key)}${Math.floor(pitch / 12) - 1}`;
}

export function intervalName(pc: number, key: KeyGuess | null): string {
  return key ? INTERVALS[(pc - key.tonicPc + 12) % 12] : pcName(pc, null);
}

/** Scale degree within the detected scale; outside notes as an altered neighbour (♭3, ♯4). */
export function degreeName(pc: number, key: KeyGuess | null): string {
  if (!key) return pcName(pc, null);
  const i = key.scale.indexOf(pc);
  if (i >= 0) return String(i + 1);
  const above = key.scale.indexOf((pc + 1) % 12);
  if (above >= 0) return `♭${above + 1}`;
  const below = key.scale.indexOf((pc + 11) % 12);
  return below >= 0 ? `♯${below + 1}` : INTERVALS[(pc - key.tonicPc + 12) % 12];
}

export const fixed = (v: number | null | undefined, digits = 1) => (v === null || v === undefined || !Number.isFinite(v) ? '–' : v.toFixed(digits));
export const pct = (v: number | null | undefined) => (v === null || v === undefined ? '–' : `${Math.round(v * 100)}%`);
export const signed = (v: number, digits = 1) => `${v > 0 ? '+' : v < 0 ? '−' : '±'}${Math.abs(v).toFixed(digits)}`;

const WORDS: Record<string, string> = { tight: 'Tight', acceptable: 'Acceptable', loose: 'Loose', 'cant-tell': "Can't tell", short: 'Too short' };
/** Verdict as a word, never a colour (Core spec §4.4). */
export const verdictWord = (v: VerdictResult | null | undefined) => (v ? WORDS[v.verdict] ?? v.verdict : '–');

/** Confidence 0–1 → class: the readout fades when the engine is unsure (proposal §13). */
export const sureClass = (confidence: number) => (confidence < 0.35 ? 'unsure' : confidence < 0.6 ? 'fair' : '');

const SVGNS = 'http://www.w3.org/2000/svg';
export function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}, ...children: (SVGElement | string)[]): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  for (const c of children) el.append(c);
  return el;
}

/** Visually hidden data table: the text alternative for a chart (Core spec §7). */
export function srTable(caption: string, head: string[], rows: (string | number)[][]): HTMLTableElement {
  return h(
    'table',
    { class: 'sr-only' },
    h('caption', {}, caption),
    h('thead', {}, h('tr', {}, ...head.map((c) => h('th', { scope: 'col' }, c)))),
    h('tbody', {}, ...rows.map((r) => h('tr', {}, ...r.map((c, i) => (i === 0 ? h('th', { scope: 'row' }, String(c)) : h('td', {}, String(c))))))),
  );
}

/** Small "waiting" message every card shows before it has data. */
export const waiting = (text: string) => h('p', { class: 'waiting' }, text);

/** Line sparkline over (x, y) points; returns null with fewer than two points. */
export function sparkline(points: { x: number; y: number }[], label: string, opts: { w?: number; hgt?: number; zero?: boolean } = {}): SVGSVGElement | null {
  if (points.length < 2) return null;
  const w = opts.w ?? 200;
  const hgt = opts.hgt ?? 40;
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const x0 = Math.min(...xs);
  const x1 = Math.max(...xs);
  let y0 = opts.zero ? 0 : Math.min(...ys);
  let y1 = Math.max(...ys);
  if (y1 - y0 < 1e-9) {
    y0 -= 1;
    y1 += 1;
  }
  const px = (x: number) => ((x - x0) / (x1 - x0 || 1)) * (w - 2) + 1;
  const py = (y: number) => hgt - 2 - ((y - y0) / (y1 - y0)) * (hgt - 4);
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${px(p.x).toFixed(1)},${py(p.y).toFixed(1)}`).join('');
  return svg('svg', { class: 'spark', viewBox: `0 0 ${w} ${hgt}`, preserveAspectRatio: 'none', role: 'img', 'aria-label': label }, svg('path', { d, 'vector-effect': 'non-scaling-stroke' }));
}
