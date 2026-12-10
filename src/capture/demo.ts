/**
 * A simulated hardware sequencer: sends MIDI Start, clock (24 ppq) and a 4-bar pattern (drums on channel 10,
 * bass on 1, chords on 2, lead on 3) with real timestamps, through the same path as a hardware input.
 */
type Send = (t: number, bytes: number[]) => void;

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

export class DemoSequencer {
  bpm = 112;
  running = false;
  private send: Send | null = null;
  private timer: number | null = null;
  private t0 = 0;
  private pulse = 0;
  private queue: { t: number; b: number[] }[] = [];
  private pat = pattern();
  private loopNo = 0;
  onNote: ((t: number, bytes: number[]) => void) | null = null;

  connect(fn: Send | null) {
    if (!fn) this.stop();
    this.send = fn;
  }

  /** Clock keeps running while connected (like hardware with external sync), pattern plays after Start. */
  start() {
    if (!this.send) return;
    this.stop();
    this.running = true;
    this.t0 = performance.now() + 100;
    this.pulse = 0;
    this.loopNo = 0;
    this.queue = [{ t: this.t0 - 2, b: [0xfa] }];
    this.enqueueLoop(0);
    this.timer = window.setInterval(() => this.tick(), 10);
  }

  stop() {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    const wasRunning = this.running;
    this.running = false;
    const pending = this.queue;
    this.queue = [];
    if (wasRunning && this.send) {
      const t = performance.now();
      for (const q of pending) if ((q.b[0] & 0xf0) === 0x80) this.emit(t, q.b);
      this.emit(t, [0xfc]);
    }
  }

  private get pulseMs() {
    return 60000 / this.bpm / 24;
  }

  private enqueueLoop(loop: number) {
    const sixteenth = this.pulseMs * 6;
    const base = this.t0 + loop * 64 * sixteenth;
    for (const n of this.pat) {
      const on = base + n.on * sixteenth;
      this.queue.push({ t: on, b: [0x90 | n.ch, n.p, n.v] });
      this.queue.push({ t: on + n.len * sixteenth * (n.ch === 9 ? 0.2 : 0.85), b: [0x80 | n.ch, n.p, 0] });
    }
    this.queue.sort((a, b) => a.t - b.t);
  }

  private emit(t: number, b: number[]) {
    this.send?.(t, b);
    if ((b[0] & 0xf0) === 0x90 || (b[0] & 0xf0) === 0x80) this.onNote?.(t, b);
  }

  private tick() {
    const now = performance.now();
    while (this.t0 + this.pulse * this.pulseMs <= now) {
      this.emit(this.t0 + this.pulse * this.pulseMs, [0xf8]);
      this.pulse++;
    }
    while (this.queue.length && this.queue[0].t <= now) {
      const q = this.queue.shift()!;
      this.emit(q.t, q.b);
    }
    const loopLen = 64 * 6 * this.pulseMs;
    if (now > this.t0 + (this.loopNo + 1) * loopLen - 500) {
      this.loopNo++;
      this.enqueueLoop(this.loopNo);
    }
  }
}
