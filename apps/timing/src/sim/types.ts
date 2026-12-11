/**
 * The MIDI port interface (Core spec §4.1), mirrored from core's midi/types.ts and scheduler/clock.ts until core
 * ships them (Core spec §3: keep a local version until the package lands). Same names and shapes, so the swap is an
 * import change. Timestamps are ms on the performance.now() timeline (Core spec §4.2).
 */

export type PortKind = 'hardware' | 'simulated';
export type PortDirection = 'input' | 'output';
export type PortState = 'connected' | 'disconnected';

export interface MidiMessage {
  /** One complete MIDI message. */
  data: Uint8Array;
  /** When the message arrived, ms on the performance.now() timeline. Never the time the listener runs. */
  timeStamp: number;
}

export type MidiMessageListener = (msg: MidiMessage) => void;

export interface MidiPortInfo {
  /** Stable for the session; devices are recognised across sessions by `name`. */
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
  /** Drop messages queued with a future timestamp that have not left yet, where the port supports it. */
  clear(): void;
}

export type MidiPort = MidiInputPort | MidiOutputPort;

export interface TimerClock {
  /** Now, ms on the performance.now() timeline. */
  now(): number;
  /** Run `fn` once at time `t` (at once if `t` has passed). Returns a cancel function. */
  at(t: number, fn: () => void): () => void;
}
