/**
 * Playback with the built-in sound (proposal §12): schedules notes a little ahead on core's Synth, follows the
 * tempo map, loops a range and switches between two versions (A/B) at the same position. The position runs on
 * the page clock, so the playhead moves even before the browser lets audio start.
 */
import { Synth } from '@miditools/core';
import { pairNotes, tempoMap, ticksToSeconds, type TempoPoint } from '../notes';
import type { MidiFileModel } from '../types';

interface Sched {
  sec: number;
  dur: number;
  pitch: number;
  vel: number;
  drum: boolean;
}

interface Version {
  file: MidiFileModel;
  notes: Sched[];
  tempos: TempoPoint[];
}

const LOOKAHEAD = 0.15;

export class Player {
  private synth: Synth | null = null;
  private versions: Record<'a' | 'b', Version | null> = { a: null, b: null };
  which: 'a' | 'b' = 'b';
  playing = false;
  loop: [number, number] | null = null;
  private posSec = 0; // position at `t0`
  private t0 = 0;
  private next = 0;
  private timer = 0;
  /** Called on every tick of playback with the position in ticks. */
  onTick: (tick: number) => void = () => {};
  onStop: () => void = () => {};

  /** A: the original, B: the edited file. */
  setVersions(a: MidiFileModel, b: MidiFileModel) {
    const keep = this.playing ? this.tick() : null;
    this.versions = { a: this.prep(a, this.versions.a), b: this.prep(b, this.versions.b) };
    if (keep !== null) this.seekTick(keep);
  }

  private prep(file: MidiFileModel, old: Version | null): Version {
    if (old && old.file === file) return old;
    const tempos = tempoMap(file);
    const notes = pairNotes(file)
      .map((n) => {
        const sec = ticksToSeconds(file, n.start, tempos);
        return { sec, dur: ticksToSeconds(file, n.end, tempos) - sec, pitch: n.pitch, vel: n.vel, drum: n.ch === 9 };
      })
      .sort((x, y) => x.sec - y.sec);
    return { file, notes, tempos };
  }

  private get cur(): Version | null {
    return this.versions[this.which];
  }

  private now() {
    return performance.now() / 1000;
  }

  /** Position in seconds. */
  pos(): number {
    return this.playing ? this.posSec + (this.now() - this.t0) : this.posSec;
  }

  tick(): number {
    const v = this.cur;
    return v ? secondsToTicks(v.file, this.pos(), v.tempos) : 0;
  }

  seekTick(tick: number) {
    const v = this.cur;
    if (!v) return;
    this.seekSec(ticksToSeconds(v.file, tick, v.tempos));
  }

  private seekSec(sec: number) {
    this.synth?.stopAll();
    this.posSec = Math.max(0, sec);
    this.t0 = this.now();
    const v = this.cur;
    this.next = v ? lowerBound(v.notes, this.posSec) : 0;
  }

  play() {
    if (this.playing || !this.cur) return;
    try {
      this.synth ??= new Synth();
      void this.synth.resume();
    } catch {
      this.synth = null; // no audio here: the playhead still runs
    }
    const v = this.cur;
    const end = this.endSec();
    if (this.loop) {
      const [a, b] = this.loopSec();
      if (this.posSec < a || this.posSec >= b) this.posSec = a;
    } else if (this.posSec >= end) this.posSec = 0;
    this.playing = true;
    this.t0 = this.now();
    this.next = lowerBound(v.notes, this.posSec);
    this.timer = window.setInterval(() => this.pump(), 25);
    this.pump();
  }

  stop() {
    if (!this.playing) return;
    this.posSec = this.pos();
    this.playing = false;
    clearInterval(this.timer);
    this.synth?.stopAll();
    this.onStop();
  }

  toggle() {
    if (this.playing) this.stop();
    else this.play();
  }

  /** Switches between original and edited at the same position. */
  switchTo(which: 'a' | 'b') {
    if (which === this.which) return;
    const t = this.tick();
    this.which = which;
    this.seekTick(t);
  }

  private endSec() {
    const v = this.cur!;
    const last = v.notes.reduce((m, n) => Math.max(m, n.sec + n.dur), 0);
    return last;
  }

  private loopSec(): [number, number] {
    const v = this.cur!;
    return [ticksToSeconds(v.file, this.loop![0], v.tempos), ticksToSeconds(v.file, this.loop![1], v.tempos)];
  }

  private pump() {
    const v = this.cur;
    if (!this.playing || !v) return;
    let pos = this.pos();
    if (this.loop) {
      const [a, b] = this.loopSec();
      if (pos >= b) {
        this.seekSec(a);
        pos = a;
      }
    } else if (pos >= this.endSec() + 0.3) {
      this.onTick(this.tick());
      this.stop();
      this.posSec = 0;
      return;
    }
    const s = this.synth;
    const horizon = pos + LOOKAHEAD;
    const stopAt = this.loop ? this.loopSec()[1] : Infinity;
    while (this.next < v.notes.length && v.notes[this.next].sec < horizon && v.notes[this.next].sec < stopAt) {
      const n = v.notes[this.next++];
      if (!s || n.sec < pos - 0.05) continue;
      const when = s.ctx.currentTime + Math.max(0, n.sec - pos);
      const dur = this.loop ? Math.min(n.dur, stopAt - n.sec) : n.dur;
      if (n.drum) s.drum(n.pitch, n.vel, when);
      else s.note(n.pitch, n.vel, when, dur, n.pitch < 48);
    }
    this.onTick(this.tick());
  }
}

function lowerBound(notes: Sched[], sec: number): number {
  let lo = 0;
  let hi = notes.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (notes[m].sec < sec - 1e-6) lo = m + 1;
    else hi = m;
  }
  return lo;
}

/** The tick at a time in seconds, following the tempo map. */
export function secondsToTicks(file: MidiFileModel, sec: number, tempos: TempoPoint[]): number {
  const dv = file.division;
  if (!('ppq' in dv)) return sec * (dv.fps === 29 ? 29.97 : dv.fps) * dv.ticksPerFrame;
  let s = 0;
  for (let i = 0; i < tempos.length; i++) {
    const a = tempos[i];
    const b = tempos[i + 1];
    const spt = a.usPerBeat / 1e6 / dv.ppq;
    const seg = b ? (b.tick - a.tick) * spt : Infinity;
    if (sec < s + seg) return a.tick + (sec - s) / spt;
    s += seg;
  }
  return 0;
}
