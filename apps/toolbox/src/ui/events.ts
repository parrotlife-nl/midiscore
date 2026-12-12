/**
 * The event list (proposal §10): everything that is not a note, as rows to filter, edit and delete. The only
 * place in the Toolbox that speaks of "events".
 */
import { h } from '@miditools/ui';
import { eventValue, type Edit } from '../edit';
import type { EventData, MidiFileModel } from '../types';
import { deviceCcName } from './names';
import { bbt, type RollBar as Bar } from '@miditools/ui';

const CC_NAMES: Record<number, string> = {
  0: 'Bank select', 1: 'Modulation', 2: 'Breath', 4: 'Foot', 5: 'Portamento time', 6: 'Data entry', 7: 'Volume', 8: 'Balance',
  10: 'Pan', 11: 'Expression', 32: 'Bank select LSB', 64: 'Sustain', 65: 'Portamento', 66: 'Sostenuto', 67: 'Soft pedal',
  71: 'Resonance', 72: 'Release', 73: 'Attack', 74: 'Cutoff', 91: 'Reverb', 93: 'Chorus', 98: 'NRPN LSB', 99: 'NRPN MSB',
  100: 'RPN LSB', 101: 'RPN MSB', 120: 'All sound off', 121: 'Reset controllers', 123: 'All notes off',
};

export const EVENT_FILTERS: [string, string][] = [
  ['all', 'All events'],
  ['cc', 'Controllers (CC)'],
  ['bend', 'Pitch bend'],
  ['program', 'Program change'],
  ['aftertouch', 'Aftertouch'],
  ['sysex', 'SysEx'],
  ['meta', 'Meta events'],
];

function kindOf(e: EventData): string {
  switch (e.type) {
    case 'noteOn':
    case 'noteOff':
      return 'note';
    case 'controller':
      return 'cc';
    case 'pitchBend':
      return 'bend';
    case 'programChange':
      return 'program';
    case 'channelAftertouch':
    case 'noteAftertouch':
      return 'aftertouch';
    case 'sysEx':
    case 'endSysEx':
      return 'sysex';
    default:
      return 'meta';
  }
}

function typeLabel(e: EventData): string {
  switch (e.type) {
    case 'controller':
    {
      const name = deviceCcName(e.controllerType) ?? CC_NAMES[e.controllerType];
      return `CC ${e.controllerType}${name ? ` ${name}` : ''}`;
    }
    case 'pitchBend':
      return 'Pitch bend';
    case 'programChange':
      return 'Program change';
    case 'channelAftertouch':
      return 'Channel aftertouch';
    case 'noteAftertouch':
      return `Poly aftertouch ${e.noteNumber}`;
    case 'sysEx':
    case 'endSysEx':
      return `SysEx (${e.data.length} bytes)`;
    case 'setTempo':
      return 'Tempo (BPM)';
    case 'timeSignature':
      return 'Meter';
    default:
      return e.type.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());
  }
}

function shown(e: EventData): string {
  if (e.type === 'sysEx' || e.type === 'endSysEx') return Array.from(e.data).slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join(' ') + (e.data.length > 12 ? ' …' : '');
  const v = eventValue(e);
  if (v !== undefined) return String(v);
  if (e.type === 'keySignature') return `${e.key} ${e.scale ? 'minor' : 'major'}`;
  return '';
}

const PAGE = 300;

export class EventList {
  filter = 'all';
  private limit = PAGE;

  constructor(private onEdit: (edits: Edit[], label: string) => void) {}

  el(file: MidiFileModel, bars: Bar[]): HTMLElement {
    const rows: { t: number; i: number; tick: number; e: EventData }[] = [];
    const counts: Record<string, number> = {};
    file.tracks.forEach((tr, t) =>
      tr.events.forEach(({ tick, ev }, i) => {
        const k = kindOf(ev);
        if (k === 'note') return;
        counts[k] = (counts[k] ?? 0) + 1;
        if (this.filter === 'all' || this.filter === k) rows.push({ t, i, tick, e: ev });
      }),
    );
    rows.sort((a, b) => a.tick - b.tick || a.t - b.t || a.i - b.i);
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    const filterSel = h('select', {
      'aria-label': 'Show events of type',
      onchange: (ev: Event) => {
        this.filter = (ev.target as HTMLSelectElement).value;
        this.limit = PAGE;
        this.refresh(file, bars);
      },
    }, ...EVENT_FILTERS.map(([v, l]) => h('option', { value: v, selected: v === this.filter }, `${l} (${v === 'all' ? total : counts[v] ?? 0})`)));
    const body = h('tbody', {}, ...rows.slice(0, this.limit).map((r) => {
      const v = eventValue(r.e);
      const ch = 'channel' in r.e ? String(r.e.channel + 1) : '–';
      const label = typeLabel(r.e);
      return h('tr', {},
        h('td', { class: 'num' }, bbt(bars, r.tick)),
        h('td', { class: 'num' }, String(r.t + 1)),
        h('td', { class: 'num' }, ch),
        h('td', {}, label),
        h('td', {}, v === undefined
          ? h('span', { class: 'num dim' }, shown(r.e))
          : h('input', {
              type: typeof v === 'number' ? 'number' : 'text', value: String(v), class: 'evval', 'aria-label': `${label} value at ${bbt(bars, r.tick)}`,
              onchange: (ev: Event) => {
                const raw = (ev.target as HTMLInputElement).value;
                this.onEdit([{ t: 'value', e: [r.t, r.i], value: typeof v === 'number' ? Number(raw) : raw }], `Change ${label.toLowerCase()}`);
              },
            })),
        h('td', {}, h('button', { class: 'x', title: 'Delete', 'aria-label': `Delete ${label} at ${bbt(bars, r.tick)}`, onclick: () => this.onEdit([{ t: 'delEvent', e: [r.t, r.i] }], `Delete ${label.toLowerCase()}`) }, '×')));
    }));
    const root = h('section', { class: 'events', 'aria-label': 'Event list' },
      h('div', { class: 'row' }, filterSel, h('span', { class: 'lbl' }, rows.length > this.limit ? `Showing ${this.limit} of ${rows.length}` : `${rows.length} events`),
        rows.length > this.limit ? h('button', { class: 'btn small', onclick: () => { this.limit += PAGE * 3; this.refresh(file, bars); } }, 'Show more') : ''),
      rows.length
        ? h('div', { class: 'evscroll' }, h('table', { class: 'tracks evtable' },
            h('thead', {}, h('tr', {}, h('th', {}, 'Position'), h('th', {}, 'Track'), h('th', {}, 'Ch'), h('th', {}, 'Type'), h('th', {}, 'Value'), h('th', {}, ''))),
            body))
        : h('p', { class: 'lbl' }, 'No events of this type.'));
    this.root = root;
    return root;
  }

  private root: HTMLElement | null = null;

  private refresh(file: MidiFileModel, bars: Bar[]) {
    const old = this.root;
    const next = this.el(file, bars);
    old?.replaceWith(next);
  }
}
