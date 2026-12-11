/**
 * Export (proposal §12): the session as a MIDI file, the event log as midicsv, the analysis bar by bar and the
 * markers, each a download. A top-bar popover; every item that has nothing to export yet is disabled and says why.
 */
import { download, writeMidiCsv, writeMidiFile } from '@miditools/core';
import { h } from '@miditools/ui';
import type { EngineInput, EngineOptions, Snapshot } from '../engine';
import { barFigures, barsCsv, barsExport, barsJson } from '../export/bars';
import { exportName, markersExport, markersJson } from '../export/files';
import { fileEvent, sessionModel, type SessionMidiOptions } from '../export/midi';
import { markerLabel, type Marker } from './markers';
import { Popover } from './popover';

/** What the export reads from the app, at the moment of exporting. */
export interface ExportSource {
  events(): EngineInput[];
  /** The session's analysis (live, or the whole-session result once stopped). */
  snapshot(): Snapshot;
  markers(): Marker[];
  /** "Live session" or the opened file's name. */
  name(): string;
  portName(port: string): string;
  options(): EngineOptions;
  say(text: string, err?: boolean): void;
}

/** Where a marker's bar begins on the session timeline: its own stored grid knows the bar lines around it. */
export function markerBarStart(m: Marker): number {
  const g = m.snapshot.grid;
  return g ? g.originMs + (m.bar - 1) * g.beatsPerBar * g.beatMs : m.t;
}

const markerText = (m: Marker) => (m.note ? `${markerLabel(m)}: ${m.note}` : markerLabel(m));

interface Item {
  button: HTMLButtonElement;
  reason: HTMLElement;
}

type ItemId = 'midi' | 'csv' | 'barsCsv' | 'barsJson' | 'markers';

export class ExportMenu {
  pop = new Popover('export-panel', 'Export', 'Save the session, its event log, the analysis bar by bar or the markers', () => this.refresh());
  private items = {} as Record<ItemId, Item>;
  private sig = '';

  constructor(private src: ExportSource) {
    const list = h('ul', { class: 'export-list' });
    const item = (id: ItemId, label: string, run: () => void) => {
      const reason = h('span', { class: 'export-why', id: `export-why-${id}` });
      const button = h('button', { class: 'btn small', type: 'button', 'aria-describedby': reason.id }, label);
      button.addEventListener('click', () => {
        try {
          run();
        } catch (e) {
          this.src.say(`Export failed: ${e instanceof Error ? e.message : String(e)}`, true);
        }
      });
      list.append(h('li', {}, button, reason));
      this.items[id] = { button, reason };
    };
    item('midi', 'Session as MIDI file', () => this.save(writeMidiFile(this.model()), 'mid', 'audio/midi'));
    item('csv', 'Event log as CSV (midicsv)', () => this.save(writeMidiCsv(this.model()), 'csv', 'text/csv'));
    item('barsCsv', 'Bar by bar as CSV', () => this.bars('csv'));
    item('barsJson', 'Bar by bar as JSON', () => this.bars('json'));
    item('markers', 'Markers as JSON', () => this.save(markersJson(markersExport(this.src.markers(), this.start(), this.src.name())), 'json', 'application/json'));
    this.pop.panel.append(h('h2', { class: 'pop-title' }, 'Export'), list);
  }

  /** Called with the app's regular top-bar update: keeps the reasons current while the panel is open. */
  update() {
    if (this.pop.open) this.refresh();
  }

  refresh() {
    const events = this.src.events();
    const markers = this.src.markers().length;
    const grid = !!this.src.snapshot().grid;
    const sig = `${events.length}:${markers}:${grid}`;
    if (sig === this.sig) return;
    this.sig = sig;
    const nothing = events.some((e) => fileEvent(e.bytes)) ? '' : 'Nothing recorded yet: record, or open a file.';
    const bars = nothing || (grid ? '' : 'No bars yet: the analysis has not found the beat.');
    const why: Record<ItemId, string> = { midi: nothing, csv: nothing, barsCsv: bars, barsJson: bars, markers: markers ? '' : 'No markers yet: press M while it plays.' };
    for (const [id, it] of Object.entries(this.items) as [ItemId, Item][]) {
      it.button.disabled = !!why[id];
      it.reason.textContent = why[id];
      it.reason.hidden = !why[id];
    }
  }

  private start(): number {
    const ev = this.src.events();
    return ev.length ? ev[0].t : 0;
  }

  private save(data: Uint8Array | string, ext: string, type: string) {
    const name = exportName(ext);
    download(data, name, type);
    this.src.say(`Saved ${name}.`);
  }

  /** One file model for both the MIDI file and the midicsv log, so the CSV is exactly the exported file. */
  private model() {
    const s = this.src.snapshot();
    const opts: SessionMidiOptions = {
      title: this.src.name(),
      timing: { grid: s.grid, meter: s.meter, bpm: s.tempo.bpm },
      portName: (p) => this.src.portName(p),
      markers: this.src.markers().map((m) => ({ t: markerBarStart(m), text: markerText(m) })),
    };
    return sessionModel(this.src.events(), opts);
  }

  private bars(kind: 'csv' | 'json') {
    const figures = barFigures(this.src.events(), this.src.options());
    if (!figures.length) {
      this.src.say('No bars to export: the analysis found no beat in this session.', true);
      return;
    }
    const x = barsExport(figures, this.start(), this.src.name());
    if (kind === 'csv') this.save(barsCsv(x), 'csv', 'text/csv');
    else this.save(barsJson(x), 'json', 'application/json');
  }
}
