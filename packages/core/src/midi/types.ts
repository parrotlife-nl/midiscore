/**
 * The one MIDI port interface for every tool (Core spec §4.1). Web MIDI implements it today, a native
 * implementation can later, and simulated ports implement it for tests and demos. Timestamps are milliseconds on
 * the performance.now() timeline (Core spec §4.2).
 */

export type PortKind = 'hardware' | 'simulated';
export type PortDirection = 'input' | 'output';
export type PortState = 'connected' | 'disconnected';

export interface MidiMessage {
  /** One complete MIDI message (a whole SysEx message included). */
  data: Uint8Array;
  /** When the message arrived, ms on the performance.now() timeline. Never the time the listener runs. */
  timeStamp: number;
}

export type MidiMessageListener = (msg: MidiMessage) => void;

export interface MidiPortInfo {
  /** Stable for the session; devices are recognised across sessions by `name` (Core spec §4.1). */
  readonly id: string;
  readonly name: string;
  readonly manufacturer: string;
  readonly kind: PortKind;
  readonly direction: PortDirection;
  readonly state: PortState;
}

export interface MidiInputPort extends MidiPortInfo {
  readonly direction: 'input';
  /** Listen to every message from this port; any number of listeners. Returns the unsubscribe function. */
  addListener(fn: MidiMessageListener): () => void;
}

export interface MidiOutputPort extends MidiPortInfo {
  readonly direction: 'output';
  /** Send one message, at `timestamp` (performance.now() ms) or now when omitted or past. */
  send(data: ArrayLike<number>, timestamp?: number): void;
  /**
   * Drop messages queued with a future timestamp that have not left yet. Returns false where the port cannot
   * (no MIDIOutput.clear() in this browser): those messages still go out.
   */
  clear(): boolean;
}

export type MidiPort = MidiInputPort | MidiOutputPort;

/** A set of ports, several inputs and outputs used at once. A voice is a port plus a channel. */
export interface MidiAccess {
  /** Whether SysEx may be sent and received (only tools that need it ask, Core spec §4.1). */
  readonly sysex: boolean;
  inputs(): MidiInputPort[];
  outputs(): MidiOutputPort[];
  input(id: string): MidiInputPort | null;
  output(id: string): MidiOutputPort | null;
  /** A port was connected or disconnected (or added or removed). Returns the unsubscribe function. */
  onStateChange(fn: (port: MidiPort) => void): () => void;
}
