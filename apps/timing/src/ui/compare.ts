/**
 * Compare (Timing §10): 2–4 runs of the same test, usually from different setups. Overlaid CDFs, the key numbers
 * side by side, and one plain line on the difference, built from the numbers per test type.
 */
import { percentileOfSorted } from '@miditools/core';
import { h } from '@miditools/ui';
import { floorFor } from '../analysis/index';
import type { Run, TestResult } from '../types';
import { Chart, DASHES, type CdfSeries } from './chart';
import { count, ms, testInfo, verdictHeadline } from './format';
import { numbersFor, samplesOf } from './report';

export const MAX_COMPARE = 4;
export const LETTERS = ['A', 'B', 'C', 'D'] as const;

/** Runs can be compared when there are 2–4 of one test. */
export function canCompare(runs: readonly Pick<Run, 'test'>[]): boolean {
  return runs.length >= 2 && runs.length <= MAX_COMPARE && runs.every((r) => r.test === runs[0]!.test);
}

/** How each compared run is named: its setup, or its date when the setups are the same. */
export function runLabels(runs: readonly Run[]): string[] {
  const names = runs.map((r) => r.setupName);
  const unique = new Set(names).size === names.length;
  return runs.map((r, i) => (unique ? r.setupName : `${r.setupName}, ${new Date(r.date).toLocaleString()}`) || LETTERS[i]!);
}

/** The values the CDF is drawn from, sorted, and what they measure. */
export function distribution(result: TestResult): { sorted: number[]; label: string } {
  const sort = (v: number[]) => v.sort((a, b) => a - b);
  switch (result.test) {
    case 'clock-stability':
    case 'own-clock':
      return { sorted: sort(result.residuals.map(([, y]) => Math.abs(y))), label: 'pulse offset from the steady line (ms)' };
    case 'round-trip':
      return { sorted: sort([...result.delays]), label: 'round trip (ms)' };
    case 'clock-follow':
      return { sorted: sort(result.offsets.map(([, y]) => y)), label: 'note offset (ms)' };
    case 'drift':
      return { sorted: sort(result.offsets.map(([, y]) => y)), label: 'B against A (ms)' };
    case 'self-test':
      return { sorted: sort((result.ownClock?.residuals ?? []).map(([, y]) => Math.abs(y))), label: 'own clock pulse offset (ms)' };
  }
}

/** A number the difference line talks about: lower is better for all of them. */
interface Metric {
  name: string;
  get(r: TestResult): number | undefined;
  /** 'ms' differences read "adds 0.8 ms median"; 'count' differences read "loses 3 more pings". */
  unit: 'ms' | 'count';
  /** For counts: the noun, e.g. "pings". */
  noun?: string;
  verbMore?: string;
  /** A delay reads better as time added ("adds 0.8 ms median") than as a ratio; spreads read as ratios. */
  additive?: boolean;
}

function metrics(r: TestResult): Metric[] {
  switch (r.test) {
    case 'round-trip':
      return [
        { name: 'median', get: (x) => (x.test === 'round-trip' ? x.median : undefined), unit: 'ms', additive: true },
        { name: 'P99 spread', get: (x) => (x.test === 'round-trip' ? x.spread : undefined), unit: 'ms' },
        { name: 'lost', get: (x) => (x.test === 'round-trip' ? x.lost : undefined), unit: 'count', noun: 'pings', verbMore: 'loses' },
      ];
    case 'clock-stability':
    case 'own-clock': {
      const c = (f: (x: Extract<TestResult, { test: 'clock-stability' | 'own-clock' }>) => number) => (x: TestResult) =>
        x.test === 'clock-stability' || x.test === 'own-clock' ? f(x) : undefined;
      return [
        { name: 'P99 phase jitter', get: c((x) => x.phaseJitter.p99), unit: 'ms' },
        { name: 'P99 interval jitter', get: c((x) => x.intervalJitter.p99), unit: 'ms' },
        { name: 'dropped', get: c((x) => x.dropped), unit: 'count', noun: 'pulses', verbMore: 'drops' },
      ];
    }
    case 'clock-follow':
      return [
        { name: 'follow spread', get: (x) => (x.test === 'clock-follow' ? x.spread : undefined), unit: 'ms' },
        { name: 'offset', get: (x) => (x.test === 'clock-follow' ? Math.abs(x.offset) : undefined), unit: 'ms', additive: true },
      ];
    case 'drift':
      return [
        { name: 'drift per minute', get: (x) => (x.test === 'drift' ? Math.abs(x.trendMsPerMinute) : undefined), unit: 'ms' },
        { name: 'spread', get: (x) => (x.test === 'drift' ? x.sd : undefined), unit: 'ms' },
      ];
    case 'self-test':
      return [
        { name: 'input precision', get: (x) => (x.test === 'self-test' ? x.input.floorMs : undefined), unit: 'ms' },
        { name: 'output precision', get: (x) => (x.test === 'self-test' ? x.output?.floorMs : undefined), unit: 'ms' },
      ];
  }
}

/** "doubles the P99 spread", "adds 0.8 ms median", or null when within the threshold. */
function change(m: Metric, a: number, b: number, threshold: number): string | null {
  if (m.unit === 'count') {
    const d = b - a;
    if (d === 0) return null;
    return `${m.verbMore} ${Math.abs(d)} ${d > 0 ? 'more' : 'fewer'} ${m.noun}`;
  }
  const d = b - a;
  if (Math.abs(d) < threshold) return null;
  const ratio = m.additive ? 1 : a > 0 ? b / a : Infinity;
  if (ratio >= 1.8 && ratio < 2.25) return `doubles the ${m.name}`;
  if (ratio >= 2.25 && Number.isFinite(ratio)) return `makes the ${m.name} ${ratio.toFixed(1)}× larger`;
  if (ratio > 0.4 && ratio <= 0.56) return `halves the ${m.name}`;
  if (ratio <= 0.4) return `cuts the ${m.name} by ${Math.round((1 - ratio) * 100)}%`;
  return `${d > 0 ? 'adds' : 'saves'} ${ms(Math.abs(d))} ${m.name}`;
}

/**
 * One plain line on the difference: the run that differs most from the first, against the first.
 * "Hub adds 0.80 ms median and doubles the P99 spread against Direct."
 */
export function differenceLine(runs: readonly Run[], labels = runLabels(runs)): string {
  const base = runs[0]!;
  const ms0 = metrics(base.result);
  // Below the precision floor a difference cannot be told apart from timestamp noise.
  const threshold = Math.max(0.05, ...runs.map((r) => floorFor(r.test, r.floor)));
  let best = { i: 1, parts: [] as string[], score: -1 };
  runs.forEach((r, i) => {
    if (i === 0) return;
    const parts: string[] = [];
    let score = 0;
    for (const m of ms0) {
      const a = m.get(base.result);
      const b = m.get(r.result);
      if (a === undefined || b === undefined) continue;
      const c = change(m, a, b, threshold);
      if (c) parts.push(c);
      score += Math.abs(b - a) / Math.max(threshold, Math.abs(a));
    }
    if (score > best.score) best = { i, parts, score };
  });
  const names = ms0.filter((m) => m.unit === 'ms').map((m) => m.name);
  if (best.parts.length === 0) {
    return `No clear difference: ${labels[best.i]} and ${labels[0]} are within ${ms(threshold)} on ${names.join(' and ')}.`;
  }
  const list = best.parts.length > 1 ? `${best.parts.slice(0, -1).join(', ')} and ${best.parts[best.parts.length - 1]}` : best.parts[0];
  return `${labels[best.i]} ${list} against ${labels[0]}.`;
}

/** The key numbers side by side: one row per number, one column per run. */
export function compareRows(runs: readonly Run[]): { label: string; values: string[] }[] {
  const rows: { label: string; values: string[] }[] = [];
  const byLabel = new Map<string, string[]>();
  runs.forEach((r, i) => {
    const { key } = numbersFor(r.result);
    for (const k of samplesOf(r.result) > 0 ? key : []) {
      let v = byLabel.get(k.label);
      if (!v) {
        v = runs.map(() => '–');
        byLabel.set(k.label, v);
        rows.push({ label: k.label, values: v });
      }
      v[i] = k.value;
    }
  });
  const verdict = (r: Run) => {
    if (!r.judgement) return '–';
    const hl = verdictHeadline(r.judgement);
    return hl.qualifier ? `${hl.word} (${hl.qualifier})` : hl.word;
  };
  return [
    { label: 'Verdict', values: runs.map(verdict) },
    ...rows,
    { label: 'Samples', values: runs.map((r) => count(samplesOf(r.result))) },
    { label: 'Browser', values: runs.map((r) => r.browser) },
    { label: 'Date', values: runs.map((r) => new Date(r.date).toLocaleString()) },
  ];
}

/** A short line in the run's dash pattern, for the legend. */
function dashSample(dash: readonly number[]): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', '36');
  svg.setAttribute('height', '10');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'dash-sample');
  const line = document.createElementNS(ns, 'line');
  line.setAttribute('x1', '0');
  line.setAttribute('y1', '5');
  line.setAttribute('x2', '36');
  line.setAttribute('y2', '5');
  if (dash.length) line.setAttribute('stroke-dasharray', dash.join(' '));
  svg.append(line);
  return svg;
}

export interface CompareActions {
  back?(): void;
  exportFile?(): void;
}

/** Renders the compare view; returns the element and a function that draws the chart once it is in the page. */
export function compareView(runs: readonly Run[], actions: CompareActions = {}): { el: HTMLElement; drawChart: () => void } {
  const info = testInfo(runs[0]!.test);
  const labels = runLabels(runs);
  const dists = runs.map((r) => distribution(r.result));
  const series: CdfSeries[] = runs.map((_, i) => ({ label: LETTERS[i]!, sorted: dists[i]!.sorted, dash: DASHES[i]! }));
  const xLabel = dists[0]!.label;
  const chart = new Chart(`${info.name}: cumulative distribution of ${xLabel}, one line per run`, 260);
  const head = h('tr', {}, h('th', { scope: 'col' }, ''), ...runs.map((_, i) => h('th', { scope: 'col' }, `${LETTERS[i]} · ${labels[i]}`)));

  const pctl = [1, 10, 50, 90, 99];
  const cdfTable = h(
    'table',
    { class: 'data' },
    h('caption', {}, `The chart as a table: ${xLabel} at each share of samples`),
    h('thead', {}, head.cloneNode(true)),
    h(
      'tbody',
      {},
      ...pctl.map((p) =>
        h('tr', {}, h('th', { scope: 'row' }, `P${p}`), ...dists.map((d) => h('td', { class: 'num' }, d.sorted.length ? ms(percentileOfSorted(d.sorted, p)) : '–'))),
      ),
      h('tr', {}, h('th', { scope: 'row' }, 'Max'), ...dists.map((d) => h('td', { class: 'num' }, d.sorted.length ? ms(d.sorted[d.sorted.length - 1]) : '–'))),
    ),
  );

  const el = h(
    'section',
    { class: 'compare', 'aria-label': 'Compare' },
    h('h2', {}, `Compare: ${info.name}`),
    h('p', { class: 'compare-line' }, differenceLine(runs, labels)),
    h(
      'ul',
      { class: 'legend', 'aria-label': 'Runs' },
      ...runs.map((r, i) =>
        h('li', {}, dashSample(DASHES[i]!), h('span', { class: 'legend-letter' }, LETTERS[i]), h('span', {}, labels[i]), h('span', { class: 'dim small' }, `${r.ports.input?.name ?? ''}`)),
      ),
    ),
    chart.canvas,
    h(
      'table',
      { class: 'data compare-table' },
      h('caption', {}, 'Key numbers side by side'),
      h('thead', {}, head),
      h('tbody', {}, ...compareRows(runs).map((row) => h('tr', {}, h('th', { scope: 'row' }, row.label), ...row.values.map((v) => h('td', { class: 'num' }, v))))),
    ),
    h('details', { class: 'details' }, h('summary', {}, 'Chart as a table'), cdfTable),
    h(
      'div',
      { class: 'btnrow noprint' },
      actions.back ? h('button', { id: 'compare-back', class: 'btn', type: 'button', onclick: () => actions.back!() }, 'Back to runs') : null,
      actions.exportFile ? h('button', { class: 'btn', type: 'button', onclick: () => actions.exportFile!() }, 'Export comparison (.mtrun)') : null,
    ),
  );
  return { el, drawChart: () => chart.drawCdf(series, xLabel) };
}
