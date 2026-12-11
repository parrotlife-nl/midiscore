/**
 * One list of ports for a tool: the browser's MIDI ports (once access is granted) plus any simulated ports the tool
 * adds. Several inputs and outputs can be used at once; selection of "the" input is up to the tool.
 */
import type { MidiAccess, MidiInputPort, MidiOutputPort, MidiPort } from './types';
import { hasWebMidi, requestWebMidi } from './webmidi';

export type MidiStatus = 'unsupported' | 'idle' | 'requesting' | 'denied' | 'ready';

export class MidiHub implements MidiAccess {
  status: MidiStatus = hasWebMidi() ? 'idle' : 'unsupported';
  /** Why the last request failed, as the browser put it. */
  error = '';
  readonly sysex: boolean;
  private access: MidiAccess | null = null;
  private simulated: MidiPort[] = [];
  private portListeners = new Set<(port: MidiPort) => void>();
  private statusListeners = new Set<(status: MidiStatus) => void>();

  /** `sysex`: ask for SysEx with the browser's MIDI access (only tools that need it, Core spec §4.1). */
  constructor(options: { sysex?: boolean } = {}) {
    this.sysex = !!options.sysex;
  }

  /** Ask for the browser's MIDI ports. Safe to call again: a refused request is retried, a granted one kept. */
  async request(): Promise<MidiStatus> {
    if (this.status === 'unsupported' || this.status === 'requesting' || this.status === 'ready') return this.status;
    this.setStatus('requesting');
    this.error = '';
    try {
      this.access = await requestWebMidi({ sysex: this.sysex });
      this.access.onStateChange((port) => this.emitPort(port));
      this.setStatus('ready');
    } catch (err) {
      this.error = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
      this.setStatus('denied');
    }
    return this.status;
  }

  /** Connect at once, without a prompt, when the browser already granted MIDI access to this site. */
  async requestIfGranted(): Promise<MidiStatus> {
    if (this.status !== 'idle' || typeof navigator === 'undefined' || !navigator.permissions) return this.status;
    try {
      const p = await navigator.permissions.query({ name: 'midi', sysex: this.sysex } as PermissionDescriptor);
      if (p.state === 'granted') return this.request();
    } catch {
      // Browsers without the 'midi' permission name: the user connects by hand.
    }
    return this.status;
  }

  /**
   * Add a simulated port (or any other implementation of the port interface) to the list. A simulated port passes
   * SysEx only when this hub asked for it, like the browser's ports.
   */
  add(port: MidiPort) {
    if (this.simulated.includes(port)) return;
    if (port.kind === 'simulated' && 'sysex' in port && typeof port.sysex === 'boolean') (port as { sysex: boolean }).sysex = this.sysex;
    this.simulated.push(port);
    this.emitPort(port);
  }

  remove(port: MidiPort) {
    const i = this.simulated.indexOf(port);
    if (i < 0) return;
    this.simulated.splice(i, 1);
    this.emitPort(port);
  }

  /** Hardware ports first, then simulated ones in the order they were added. */
  inputs(): MidiInputPort[] {
    return [...(this.access?.inputs() ?? []), ...this.simulated.filter((p): p is MidiInputPort => p.direction === 'input')];
  }

  outputs(): MidiOutputPort[] {
    return [...(this.access?.outputs() ?? []), ...this.simulated.filter((p): p is MidiOutputPort => p.direction === 'output')];
  }

  input(id: string): MidiInputPort | null {
    return (id && this.inputs().find((p) => p.id === id)) || null;
  }

  output(id: string): MidiOutputPort | null {
    return (id && this.outputs().find((p) => p.id === id)) || null;
  }

  onStateChange(fn: (port: MidiPort) => void): () => void {
    this.portListeners.add(fn);
    return () => this.portListeners.delete(fn);
  }

  onStatusChange(fn: (status: MidiStatus) => void): () => void {
    this.statusListeners.add(fn);
    return () => this.statusListeners.delete(fn);
  }

  private emitPort(port: MidiPort) {
    for (const fn of this.portListeners) fn(port);
  }

  private setStatus(s: MidiStatus) {
    this.status = s;
    for (const fn of this.statusListeners) fn(s);
  }
}
