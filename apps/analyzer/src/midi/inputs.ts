/**
 * Several MIDI inputs at once (proposal §6.1), on top of core's MidiHub, which drives one input per instance.
 * One directory hub lists the ports and holds the permission state; each selected port gets its own hub.
 * Port ids sent to the engine are the device's port name (Core spec §4.1: devices are recognised by name),
 * and `demo` for the simulated sequencer.
 */
import { MidiHub, type MidiStatus } from '@miditools/core';

export const DEMO = 'demo';

export interface PortInfo {
  /** Port id for the engine (`demo` or the port name). */
  id: string;
  /** Web MIDI id, used to select it on a hub. */
  midiId: string;
  name: string;
  demo: boolean;
  selected: boolean;
  /** A selected port that went away stays listed as disconnected; it rejoins when it comes back. */
  connected: boolean;
  /** performance.now() of the last message from this port, 0 = none yet. */
  lastMessage: number;
}

export type InputListener = (port: string, t: number, bytes: number[]) => void;

/** Engine port id for a Web MIDI port name: `:` separates port and channel in a voice id, so it cannot appear. */
export const portId = (name: string) => name.replace(/:/g, ' ').trim() || 'MIDI';

export class Inputs {
  private directory = new MidiHub();
  private hubs = new Map<string, MidiHub>();
  private selected = new Map<string, { midiId: string; name: string; lastMessage: number }>();
  onMessage: InputListener = () => {};
  onChange: () => void = () => {};
  /** A selected port was unplugged (name). */
  onUnplugged: (name: string) => void = () => {};

  constructor() {
    this.directory.onChange = () => this.onChange();
  }

  get status(): MidiStatus {
    return this.directory.status;
  }

  get error(): string {
    return this.directory.error;
  }

  /** Ask for MIDI access (needs a user gesture the first time). The demo works without it. */
  async request(): Promise<MidiStatus> {
    return this.directory.request();
  }

  ports(): PortInfo[] {
    const out: PortInfo[] = [];
    const seen = new Set<string>();
    for (const p of this.directory.inputs()) {
      const id = p.demo ? DEMO : portId(p.name);
      if (seen.has(id)) continue;
      seen.add(id);
      const sel = this.selected.get(id);
      out.push({ id, midiId: p.id, name: p.demo ? 'Demo sequencer (simulated)' : p.name, demo: !!p.demo, selected: !!sel, connected: true, lastMessage: sel?.lastMessage ?? 0 });
    }
    // Selected ports that are no longer offered: unplugged.
    for (const [id, sel] of this.selected) {
      if (seen.has(id)) continue;
      out.push({ id, midiId: sel.midiId, name: sel.name, demo: false, selected: true, connected: false, lastMessage: sel.lastMessage });
    }
    return out;
  }

  isSelected(id: string): boolean {
    return this.selected.has(id);
  }

  get selectedIds(): string[] {
    return [...this.selected.keys()];
  }

  async setSelected(id: string, on: boolean): Promise<void> {
    if (!on) {
      const hub = this.hubs.get(id);
      if (hub) {
        hub.onChange = () => {};
        hub.onUnplugged = () => {};
        hub.select('');
      }
      this.hubs.delete(id);
      this.selected.delete(id);
      this.onChange();
      return;
    }
    if (this.selected.has(id)) return;
    const port = this.ports().find((p) => p.id === id);
    if (!port) return;
    const hub = new MidiHub();
    this.selected.set(id, { midiId: port.midiId, name: port.name, lastMessage: 0 });
    this.hubs.set(id, hub);
    hub.listen((t, bytes) => {
      const sel = this.selected.get(id);
      if (sel) sel.lastMessage = performance.now();
      this.onMessage(id, t, bytes);
    });
    if (port.demo) {
      hub.select('demo');
      // A selected demo plays straight away, like a hardware sequencer that is already running.
      hub.demo.start();
    } else {
      await hub.request();
      hub.onChange = () => this.onChange();
      hub.onUnplugged = (name) => this.onUnplugged(name);
      hub.select(port.midiId);
    }
    this.onChange();
  }

  /** Restart the demo sequencer from bar 1 (it sends Start), as pressing play on it would. */
  restartDemo(): void {
    this.hubs.get(DEMO)?.demo.start();
  }

  /** Every port except the demo that is not plugged in. */
  unplugged(): PortInfo[] {
    return this.ports().filter((p) => p.selected && !p.connected);
  }

  /** Real (non-demo) ports offered by the browser. */
  devices(): PortInfo[] {
    return this.ports().filter((p) => !p.demo && p.connected);
  }
}
