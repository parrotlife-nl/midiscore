/**
 * Playback (proposal §5.6): plays the score model (so edits are heard) or the raw recording, to the built-in synth or
 * a MIDI output port, with a cursor callback.
 */
import type { PlayNote, Performance } from './perform';
import { msToTick, tickToMs } from './perform';
import type { Synth } from './synth';

export interface PlayOptions {
  fromTick: number;
  loop?: { from: number; to: number };
  output: MIDIOutput | null;
  onTick: (tick: number, sounding: Set<string>) => void;
  onEnd: () => void;
}

export class Player {
  private timer: number | null = null;
  private raf: number | null = null;
  private startCtx = 0;
  private startPerf = 0;
  private startTick = 0;
  private idx = 0;
  private cidx = 0;
  /** Click on every beat while playing (can be switched during playback). */
  metronome = false;
  private perf: Performance | null = null;
  private opts: PlayOptions | null = null;
  private sentOn: { ch: number; pitch: number }[] = [];
  playing = false;

  constructor(private synth: Synth) {}

  play(perf: Performance, opts: PlayOptions) {
    this.stop();
    this.perf = perf;
    this.opts = opts;
    this.playing = true;
    void this.synth.resume();
    this.begin(opts.fromTick);
    this.timer = window.setInterval(() => this.schedule(), 25);
    const frame = () => {
      if (!this.playing) return;
      const t = this.currentTick();
      const sounding = new Set<string>();
      for (const n of perf.notes) {
        if (n.start > t) break;
        if (n.end > t) for (const id of n.ids) {
          const sp = perf.spans.get(id);
          if (sp && sp[0] <= t && sp[1] > t) sounding.add(id);
        }
      }
      opts.onTick(t, sounding);
      this.raf = requestAnimationFrame(frame);
    };
    this.raf = requestAnimationFrame(frame);
  }

  private begin(tick: number) {
    this.startTick = tick;
    this.startCtx = this.synth.ctx.currentTime + 0.08;
    this.startPerf = performance.now() + 80;
    this.idx = this.perf!.notes.findIndex((n) => n.start >= tick);
    if (this.idx < 0) this.idx = this.perf!.notes.length;
    const clicks = this.perf!.clicks ?? [];
    this.cidx = clicks.findIndex((c) => c.at >= tick);
    if (this.cidx < 0) this.cidx = clicks.length;
  }

  currentTick(): number {
    if (!this.perf) return 0;
    const elapsed = Math.max(0, (this.synth.ctx.currentTime - this.startCtx) * 1000);
    return msToTick(tickToMs(this.startTick, this.perf.tempo) + elapsed, this.perf.tempo);
  }

  private tickToCtx(tick: number): number {
    const p = this.perf!;
    return this.startCtx + (tickToMs(tick, p.tempo) - tickToMs(this.startTick, p.tempo)) / 1000;
  }

  private schedule() {
    const p = this.perf!;
    const o = this.opts!;
    const horizon = this.synth.ctx.currentTime + 0.15;
    const end = o.loop ? o.loop.to : p.end;
    while (this.idx < p.notes.length) {
      const n = p.notes[this.idx];
      if (n.start >= end) break;
      const when = this.tickToCtx(n.start);
      if (when > horizon) break;
      this.sound(n, when, Math.min(n.end, end));
      this.idx++;
    }
    const clicks = p.clicks ?? [];
    while (this.cidx < clicks.length) {
      const c = clicks[this.cidx];
      if (c.at >= end) break;
      const when = this.tickToCtx(c.at);
      if (when > horizon) break;
      if (this.metronome) this.synth.click(when, c.accent);
      this.cidx++;
    }
    if (this.tickToCtx(end) <= this.synth.ctx.currentTime) {
      if (o.loop) this.begin(o.loop.from);
      else {
        this.stop();
        o.onEnd();
      }
    }
  }

  private sound(n: PlayNote, when: number, endTick: number) {
    const o = this.opts!;
    const dur = this.tickToCtx(endTick) - when;
    if (o.output) {
      const at = this.startPerf + (when - this.startCtx) * 1000;
      const ch = n.channel & 15;
      o.output.send([0x90 | ch, n.pitch, Math.max(1, n.vel)], at);
      o.output.send([0x80 | ch, n.pitch, 0], at + Math.max(10, dur * 1000));
      this.sentOn.push({ ch, pitch: n.pitch });
      if (this.sentOn.length > 512) this.sentOn.splice(0, 256);
      return;
    }
    if (n.drum) this.synth.drum(n.pitch, n.vel, when);
    else this.synth.note(n.pitch, n.vel, when, dur, n.pitch < 48);
  }

  stop() {
    this.playing = false;
    if (this.timer !== null) clearInterval(this.timer);
    if (this.raf !== null) cancelAnimationFrame(this.raf);
    this.timer = null;
    this.raf = null;
    this.synth.stopAll();
    const out = this.opts?.output;
    if (out) {
      try {
        (out as MIDIOutput & { clear?: () => void }).clear?.();
      } catch {
        /* not supported */
      }
      for (let ch = 0; ch < 16; ch++) out.send([0xb0 | ch, 123, 0]); // all notes off
    }
    this.sentOn = [];
  }
}
