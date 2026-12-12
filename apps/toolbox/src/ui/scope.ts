/** Where an operation applies: whole file, chosen tracks or channels, a bar range, or the selected notes. */
import { h } from '@miditools/ui';
import type { Note } from '../notes';
import type { Scope, TrackSummary } from '../types';
import type { RollBar as Bar } from '@miditools/ui';

export type ScopeMode = 'file' | 'tracks' | 'channels' | 'bars' | 'notes';

const MODES: [ScopeMode, string][] = [
  ['file', 'Whole file'],
  ['tracks', 'Selected tracks'],
  ['channels', 'Selected channels'],
  ['bars', 'Bar range'],
  ['notes', 'Selected notes'],
];

export class ScopePicker {
  mode: ScopeMode = 'file';
  tracks = new Set<number>();
  /** 0–15. */
  channels = new Set<number>();
  bars: [number, number] = [1, 1];

  constructor(private onChange: () => void) {}

  /** The scope for the current choice; undefined for the whole file. Selected notes become their tracks, channels and time span. */
  scope(bars: Bar[], sel: Note[]): Scope | undefined {
    switch (this.mode) {
      case 'tracks':
        return this.tracks.size ? { tracks: [...this.tracks].sort((a, b) => a - b) } : undefined;
      case 'channels':
        return this.channels.size ? { channels: [...this.channels].sort((a, b) => a - b) } : undefined;
      case 'bars': {
        const range = barTicks(bars, this.bars[0], this.bars[1]);
        return range ? { range } : undefined;
      }
      case 'notes': {
        if (!sel.length) return undefined;
        const start = Math.min(...sel.map((n) => n.start));
        const last = Math.max(...sel.map((n) => n.start));
        return { tracks: [...new Set(sel.map((n) => n.track))].sort((a, b) => a - b), channels: [...new Set(sel.map((n) => n.ch))].sort((a, b) => a - b), range: [start, last + 1] };
      }
      default:
        return undefined;
    }
  }

  el(tracks: TrackSummary[], bars: Bar[], sel: Note[]): HTMLElement {
    const id = 'scope-mode';
    const used = [...new Set(tracks.flatMap((t) => t.channels))].sort((a, b) => a - b);
    const set = (fn: () => void) => () => {
      fn();
      this.onChange();
    };
    let detail: HTMLElement | string = '';
    if (this.mode === 'tracks')
      detail = h('fieldset', { class: 'multi' }, h('legend', {}, 'Tracks'),
        ...tracks.map((t) => h('label', { class: 'chk' }, h('input', {
          type: 'checkbox', checked: this.tracks.has(t.index), 'aria-label': `Track ${t.index + 1} ${t.name}`,
          onchange: set(() => (this.tracks.has(t.index) ? this.tracks.delete(t.index) : this.tracks.add(t.index))),
        }), `${t.index + 1} ${t.name}`)));
    else if (this.mode === 'channels')
      detail = h('fieldset', { class: 'multi channels' }, h('legend', {}, 'Channels'),
        ...used.map((c) => h('label', { class: 'chk' }, h('input', {
          type: 'checkbox', checked: this.channels.has(c - 1), 'aria-label': `Channel ${c}`,
          onchange: set(() => (this.channels.has(c - 1) ? this.channels.delete(c - 1) : this.channels.add(c - 1))),
        }), String(c))));
    else if (this.mode === 'bars') {
      const max = bars.length || 1;
      const num = (i: 0 | 1, label: string) => h('input', {
        type: 'number', min: 1, max, step: 1, value: String(this.bars[i]), 'aria-label': label,
        oninput: (e: Event) => {
          const n = (e.target as HTMLInputElement).valueAsNumber;
          if (Number.isInteger(n)) {
            this.bars[i] = Math.max(1, Math.min(max, n));
            this.onChange();
          }
        },
      });
      detail = h('div', { class: 'field' }, h('span', { class: 'lbl' }, 'Bars'), num(0, 'From bar'), h('span', { class: 'lbl' }, 'to'), num(1, 'To bar'), h('span', { class: 'lbl' }, `of ${max}`));
    } else if (this.mode === 'notes') detail = h('p', { class: 'lbl' }, sel.length ? `${sel.length} selected note${sel.length === 1 ? '' : 's'}: their tracks, channels and time span` : 'Select notes in the piano roll first.');
    return h('div', { class: 'scope' },
      h('div', { class: 'kv' }, h('label', { for: id }, 'Apply to'),
        h('select', { id, onchange: (e: Event) => { this.mode = (e.target as HTMLSelectElement).value as ScopeMode; this.onChange(); } },
          ...MODES.map(([v, l]) => h('option', { value: v, selected: v === this.mode }, l)))),
      detail);
  }
}

/** Tick range of bars a–b (1-based, inclusive). */
export function barTicks(bars: Bar[], a: number, b: number): [number, number] | null {
  if (!bars.length) return null;
  const lo = bars[Math.max(0, Math.min(a, b) - 1)] ?? bars[0];
  const hi = bars[Math.min(bars.length, Math.max(a, b)) - 1] ?? bars[bars.length - 1];
  return [lo.tick, hi.tick + hi.len];
}
