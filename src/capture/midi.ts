/** Web MIDI access and inputs (proposal §5.1). A simulated "Demo sequencer" input is always offered. */
import { DemoSequencer } from './demo';

export type MidiListener = (t: number, bytes: number[]) => void;

export interface InputPort {
  id: string;
  name: string;
  demo?: boolean;
}

export type MidiStatus = 'unsupported' | 'idle' | 'requesting' | 'denied' | 'ready';

export class MidiHub {
  status: MidiStatus = typeof navigator !== 'undefined' && 'requestMIDIAccess' in navigator ? 'idle' : 'unsupported';
  access: MIDIAccess | null = null;
  demo = new DemoSequencer();
  private listener: MidiListener | null = null;
  private current: MIDIInput | null = null;
  currentId = '';
  /** Why the last request failed, as the browser put it. */
  error = '';
  onChange: () => void = () => {};
  onUnplugged: (name: string) => void = () => {};

  async request(): Promise<MidiStatus> {
    if (this.status === 'unsupported' || this.status === 'requesting') return this.status;
    if (this.status === 'ready') return this.status;
    this.status = 'requesting';
    this.error = '';
    this.onChange();
    try {
      this.access = await navigator.requestMIDIAccess({ sysex: false });
      this.status = 'ready';
      this.access.onstatechange = (e) => {
        const port = (e as MIDIConnectionEvent).port;
        if (port && port.id === this.currentId && port.state === 'disconnected') {
          this.onUnplugged(port.name ?? 'MIDI device');
          this.current = null;
        } else if (port && port.id === this.currentId && port.state === 'connected' && !this.current) {
          this.select(this.currentId);
        }
        this.onChange();
      };
    } catch (err) {
      this.status = 'denied';
      this.error = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    }
    this.onChange();
    return this.status;
  }

  inputs(): InputPort[] {
    const list: InputPort[] = [];
    if (this.access) this.access.inputs.forEach((i) => list.push({ id: i.id, name: i.name ?? i.id }));
    list.push({ id: 'demo', name: 'Demo sequencer (simulated)', demo: true });
    return list;
  }

  outputs(): MIDIOutput[] {
    const list: MIDIOutput[] = [];
    if (this.access) this.access.outputs.forEach((o) => list.push(o));
    return list;
  }

  output(id: string): MIDIOutput | null {
    return (id && this.access?.outputs.get(id)) || null;
  }

  listen(fn: MidiListener) {
    this.listener = fn;
  }

  select(id: string) {
    if (this.current) this.current.onmidimessage = null;
    this.current = null;
    this.demo.connect(null);
    this.currentId = id;
    if (id === 'demo') {
      this.demo.connect((t, b) => this.listener?.(t, b));
    } else if (this.access) {
      const inp = this.access.inputs.get(id);
      if (inp) {
        this.current = inp;
        // Use the message's own timestamp, never the time the handler runs (§5.1).
        inp.onmidimessage = (e) => {
          const data = (e as MIDIMessageEvent).data;
          if (!data || data[0] === 0xfe) return; // active sensing
          this.listener?.(e.timeStamp, Array.from(data));
        };
      }
    }
    this.onChange();
  }

  get isDemo() {
    return this.currentId === 'demo';
  }
}
