/**
 * Web MIDI behind the port interface. This folder is the only place that touches the browser's Web MIDI API
 * (Core spec §4.1; enforced by tests/architecture.test.ts).
 */
import type { MidiAccess, MidiInputPort, MidiMessageListener, MidiOutputPort, MidiPort, PortState } from './types';
import { StampMapper } from './stamps';

export const hasWebMidi = (): boolean => typeof navigator !== 'undefined' && 'requestMIDIAccess' in navigator;

/** Ask the browser for MIDI access; rejects with the browser's own error when refused. */
export async function requestWebMidi(options: { sysex?: boolean } = {}): Promise<MidiAccess> {
  const sysex = !!options.sysex;
  return new WebMidiAccess(await navigator.requestMIDIAccess({ sysex }), sysex);
}

const stateOf = (p: MIDIPort): PortState => (p.state === 'connected' ? 'connected' : 'disconnected');

class WebInput implements MidiInputPort {
  readonly kind = 'hardware' as const;
  readonly direction = 'input' as const;
  private listeners = new Set<MidiMessageListener>();
  private stamps = new StampMapper();
  // One stable handler: re-assigning it to an open port does not reopen it or fire another statechange.
  private readonly handler = (e: Event) => {
    const data = (e as MIDIMessageEvent).data;
    if (!data) return;
    const msg = { data, timeStamp: this.stamps.map(e.timeStamp, performance.now()) };
    for (const fn of this.listeners) fn(msg);
  };

  constructor(private port: MIDIInput) {}

  get id() { return this.port.id; }
  get name() { return this.port.name ?? this.port.id; }
  get manufacturer() { return this.port.manufacturer ?? ''; }
  get state() { return stateOf(this.port); }

  addListener(fn: MidiMessageListener): () => void {
    this.listeners.add(fn);
    if (this.listeners.size === 1) this.port.onmidimessage = this.handler;
    return () => {
      this.listeners.delete(fn);
      if (!this.listeners.size && this.port.onmidimessage === this.handler) this.port.onmidimessage = null;
    };
  }

  /** After a replug the browser may hand out a new port object, or need the handler set again to reopen it. */
  rebind(port: MIDIInput) {
    if (port !== this.port && this.port.onmidimessage === this.handler) this.port.onmidimessage = null;
    // Statechanges also fire when a port merely opens; only a new port object or an unplug can change the offset.
    if (port !== this.port || port.state !== 'connected') this.stamps.reset();
    this.port = port;
    if (this.listeners.size && port.state === 'connected') port.onmidimessage = this.handler;
  }
}

class WebOutput implements MidiOutputPort {
  readonly kind = 'hardware' as const;
  readonly direction = 'output' as const;

  constructor(private port: MIDIOutput) {}

  get id() { return this.port.id; }
  get name() { return this.port.name ?? this.port.id; }
  get manufacturer() { return this.port.manufacturer ?? ''; }
  get state() { return stateOf(this.port); }

  send(data: ArrayLike<number>, timestamp?: number) {
    const bytes = data instanceof Uint8Array ? data : Uint8Array.from(data);
    if (timestamp === undefined) this.port.send(bytes);
    else this.port.send(bytes, timestamp);
  }

  clear() {
    // Not every browser implements MIDIOutput.clear() (Chrome does not); without it, queued messages still go out.
    const clear = (this.port as MIDIOutput & { clear?: () => void }).clear;
    if (typeof clear !== 'function') return false;
    try {
      clear.call(this.port);
      return true;
    } catch {
      return false;
    }
  }

  rebind(port: MIDIOutput) {
    this.port = port;
  }
}

class WebMidiAccess implements MidiAccess {
  private ins = new Map<string, WebInput>();
  private outs = new Map<string, WebOutput>();
  private listeners = new Set<(port: MidiPort) => void>();

  constructor(private access: MIDIAccess, readonly sysex: boolean) {
    access.onstatechange = (e) => {
      const p = (e as MIDIConnectionEvent).port;
      if (!p) return;
      const port = p.type === 'input' ? this.wrapInput((this.access.inputs.get(p.id) ?? p) as MIDIInput) : this.wrapOutput((this.access.outputs.get(p.id) ?? p) as MIDIOutput);
      for (const fn of this.listeners) fn(port);
    };
  }

  private wrapInput(p: MIDIInput): WebInput {
    let w = this.ins.get(p.id);
    if (!w) this.ins.set(p.id, (w = new WebInput(p)));
    else w.rebind(p);
    return w;
  }

  private wrapOutput(p: MIDIOutput): WebOutput {
    let w = this.outs.get(p.id);
    if (!w) this.outs.set(p.id, (w = new WebOutput(p)));
    else w.rebind(p);
    return w;
  }

  inputs(): MidiInputPort[] {
    const list: MidiInputPort[] = [];
    this.access.inputs.forEach((p) => list.push(this.ins.get(p.id) ?? this.wrapInput(p)));
    return list;
  }

  outputs(): MidiOutputPort[] {
    const list: MidiOutputPort[] = [];
    this.access.outputs.forEach((p) => list.push(this.outs.get(p.id) ?? this.wrapOutput(p)));
    return list;
  }

  input(id: string): MidiInputPort | null {
    const p = this.access.inputs.get(id);
    return p ? this.ins.get(id) ?? this.wrapInput(p) : null;
  }

  output(id: string): MidiOutputPort | null {
    const p = this.access.outputs.get(id);
    return p ? this.outs.get(id) ?? this.wrapOutput(p) : null;
  }

  onStateChange(fn: (port: MidiPort) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
}
