/**
 * A simulated hardware sequencer, as an input port: sends MIDI Start, clock (24 ppq) and a 4-bar pattern (drums on
 * channel 10, bass on 1, chords on 2, lead on 3) with real timestamps, through the same interface as a hardware input.
 */
import { SimulatedInput, type SimulatedPortOptions } from './port';

interface PatNote {
  ch: number;
  p: number;
  on: number; // 16ths from loop start
  len: number; // 16ths
  v: number;
}

function pattern(): PatNote[] {
  const n: PatNote[] = [];
  for (let bar = 0; bar < 4; bar++) {
    const b = bar * 16;
    for (let i = 0; i < 16; i += 2) n.push({ ch: 9, p: i === 14 && bar === 3 ? 46 : 42, on: b + i, len: 1, v: i % 4 ? 70 : 96 });
    n.push({ ch: 9, p: 36, on: b, len: 1, v: 110 }, { ch: 9, p: 36, on: b + 10, len: 1, v: 100 });
    n.push({ ch: 9, p: 38, on: b + 4, len: 1, v: 108 }, { ch: 9, p: 38, on: b + 12, len: 1, v: 108 });
    if (bar % 2 === 1) n.push({ ch: 9, p: 38, on: b + 15, len: 1, v: 34 });
  }
  const roots = [40, 36, 43, 38]; // E C G D
  roots.forEach((r, bar) => {
    const b = bar * 16;
    [0, 3, 6, 8, 10, 14].forEach((s, k) => n.push({ ch: 0, p: k === 3 ? r + 12 : r, on: b + s, len: k === 5 ? 2 : 1, v: k === 0 ? 120 : 84 }));
  });
  const chords = [
    [64, 67, 71],
    [64, 67, 72],
    [62, 67, 71],
    [62, 66, 69],
  ];
  chords.forEach((c, bar) => c.forEach((p) => n.push({ ch: 1, p, on: bar * 16, len: 15, v: 72 })));
  const lead = [
    [76, 0, 3], [79, 4, 2], [78, 6, 2], [76, 8, 6],
    [72, 16, 3], [74, 20, 2], [76, 22, 2], [71, 24, 6],
    [74, 32, 3], [76, 36, 2], [79, 38, 2], [83, 40, 6],
    [81, 48, 3], [79, 52, 2], [78, 54, 2], [74, 56, 6],
  ];
  for (const [p, on, len] of lead) n.push({ ch: 2, p, on, len, v: 88 });
  return n;
}

export class DemoSequencer extends SimulatedInput {
  bpm = 112;
  running = false;
  private t0 = 0;
  private pat = pattern();

  constructor(options: SimulatedPortOptions = {}) {
    super({ id: 'demo', name: 'Demo sequencer (simulated)', ...options });
  }

  /** Start (0xFA), then clock and the pattern; needs a listener, like hardware needs a cable. */
  start() {
    if (!this.listening) return;
    this.stop();
    this.running = true;
    this.t0 = this.clock.now() + 100;
    this.emitAt(this.t0 - 2, [0xfa]);
    this.enqueueLoop(0);
  }

  /** Stop at once: pending note-offs, then Stop (0xFC). */
  stop() {
    const wasRunning = this.running;
    this.running = false;
    const pending = this.queued();
    this.dropQueued();
    if (wasRunning && this.listening) {
      const t = this.clock.now();
      for (const q of pending) if ((q.data[0] & 0xf0) === 0x80) this.deliver(t, q.data);
      this.deliver(t, [0xfc]);
    }
  }

  protected idle() {
    this.running = false;
    this.dropQueued();
  }

  private get pulseMs() {
    return 60000 / this.bpm / 24;
  }

  /** One loop: its 384 clock pulses first (so a pulse goes before a note at the same time), then the notes. */
  private enqueueLoop(loop: number) {
    const pulses = 64 * 6;
    const sixteenth = this.pulseMs * 6;
    const base = this.t0 + loop * 64 * sixteenth;
    // The next loop is queued half a second before this one ends.
    const queueNext = this.t0 + (loop + 1) * pulses * this.pulseMs - 500;
    let armed = false;
    for (let p = 0; p < pulses; p++) {
      const t = this.t0 + (loop * pulses + p) * this.pulseMs;
      const last = p === pulses - 1;
      if (!armed && (t > queueNext || last)) {
        armed = true;
        this.emitAt(t, [0xf8], () => this.running && this.enqueueLoop(loop + 1));
      } else this.emitAt(t, [0xf8]);
    }
    for (const n of this.pat) {
      const on = base + n.on * sixteenth;
      this.emitAt(on, [0x90 | n.ch, n.p, n.v]);
      this.emitAt(on + n.len * sixteenth * (n.ch === 9 ? 0.2 : 0.85), [0x80 | n.ch, n.p, 0]);
    }
  }
}
