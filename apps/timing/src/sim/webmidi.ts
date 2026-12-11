/**
 * Web MIDI behind the port interface (Core spec §4.1), a local stand-in for core's midi/webmidi.ts. Input messages
 * keep the browser's own timeStamp (performance.now() timeline), never the time the listener runs; output sends pass
 * the timestamp through so the browser schedules them. Active sensing (0xFE) is dropped: it is noise for timing.
 */
import type { MidiInputPort, MidiMessageListener, MidiOutputPort, MidiPort } from './types';

export type MidiStatus =
  | { state: 'unsupported'; error: string }
  | { state: 'denied'; error: string }
  | { state: 'ready' };

export interface WebMidiPorts {
  status: MidiStatus;
  inputs: MidiInputPort[];
  outputs: MidiOutputPort[];
  /** A port was connected, disconnected, added or removed; `inputs`/`outputs` are already updated. Returns unsubscribe. */
  onStateChange(fn: (port: MidiPort) => void): () => void;
}

function wrapInput(port: MIDIInput): MidiInputPort {
  const listeners = new Set<MidiMessageListener>();
  const onMessage = (e: Event) => {
    const ev = e as MIDIMessageEvent;
    const data = ev.data;
    if (!data || data.length === 0 || data[0] === 0xfe) return;
    const msg = { data: new Uint8Array(data), timeStamp: ev.timeStamp };
    for (const fn of [...listeners]) fn(msg);
  };
  return {
    id: port.id,
    name: port.name ?? port.id,
    manufacturer: port.manufacturer ?? '',
    kind: 'hardware',
    direction: 'input',
    get state() {
      return port.state === 'connected' ? 'connected' : 'disconnected';
    },
    addListener(fn) {
      if (listeners.size === 0) {
        port.addEventListener('midimessage', onMessage);
        // addEventListener does not open the port implicitly (only the onmidimessage setter does).
        void port.open().catch(() => {});
      }
      listeners.add(fn);
      return () => {
        if (listeners.delete(fn) && listeners.size === 0) port.removeEventListener('midimessage', onMessage);
      };
    },
  };
}

function wrapOutput(port: MIDIOutput): MidiOutputPort {
  return {
    id: port.id,
    name: port.name ?? port.id,
    manufacturer: port.manufacturer ?? '',
    kind: 'hardware',
    direction: 'output',
    get state() {
      return port.state === 'connected' ? 'connected' : 'disconnected';
    },
    send(data, timestamp) {
      port.send(Array.from(data), timestamp);
    },
    clear() {
      (port as MIDIOutput & { clear?: () => void }).clear?.();
    },
  };
}

/** Ask for Web MIDI (no SysEx) and wrap its ports. Never throws: problems come back in `status`. */
export async function requestPorts(): Promise<WebMidiPorts> {
  const empty = (status: MidiStatus): WebMidiPorts => ({ status, inputs: [], outputs: [], onStateChange: () => () => {} });
  if (typeof navigator === 'undefined' || !('requestMIDIAccess' in navigator)) {
    return empty({ state: 'unsupported', error: 'This browser has no Web MIDI. Use Chrome, Edge or Firefox.' });
  }
  let access: MIDIAccess;
  try {
    access = await navigator.requestMIDIAccess({ sysex: false });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return empty({ state: 'denied', error: `MIDI access was refused: ${message}` });
  }
  // Wrappers are kept per port id so listeners survive a state change.
  const inputs = new Map<string, MidiInputPort>();
  const outputs = new Map<string, MidiOutputPort>();
  const result: WebMidiPorts = {
    status: { state: 'ready' },
    inputs: [],
    outputs: [],
    onStateChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  const listeners = new Set<(port: MidiPort) => void>();
  const sync = () => {
    access.inputs.forEach((p) => {
      if (!inputs.has(p.id)) inputs.set(p.id, wrapInput(p));
    });
    access.outputs.forEach((p) => {
      if (!outputs.has(p.id)) outputs.set(p.id, wrapOutput(p));
    });
    result.inputs = [...inputs.values()].filter((p) => access.inputs.has(p.id));
    result.outputs = [...outputs.values()].filter((p) => access.outputs.has(p.id));
  };
  sync();
  access.addEventListener('statechange', (e) => {
    sync();
    const port = (e as MIDIConnectionEvent).port;
    if (!port) return;
    const wrapped = port.type === 'input' ? inputs.get(port.id) : outputs.get(port.id);
    if (wrapped) for (const fn of [...listeners]) fn(wrapped);
  });
  return result;
}
