/**
 * Playback (proposal §5.6): plays the score model (so edits are heard) or the raw recording, to the built-in synth or
 * a MIDI output port, on the page's one scheduler (Core spec §4.2). Times are performance.now() ms throughout; the
 * caller's PlayerSound turns them into audio time.
 */
import { msToTick, tickToMs, type EventSource, type MidiOutputPort, type ScheduledEvent, type ScheduleHandle, type Scheduler } from '@miditools/core';
import type { Performance } from '@miditools/notation';

/** The built-in synth, addressed in performance.now() ms. */
export interface PlayerSound {
  note(pitch: number, vel: number, t: number, durMs: number, low: boolean): void;
  drum(pitch: number, vel: number, t: number): void;
  click(t: number, accent: boolean): void;
  stopAll(): void;
}

export interface PlayOptions {
  fromTick: number;
  loop?: { from: number; to: number };
  output: MidiOutputPort | null;
  onEnd: () => void;
}

/** Time between pressing play and the first note, so the first events are handed over on time. */
const LEAD_MS = 80;
/** Shortest MIDI note, so a note-off never lands on its own note-on. */
const MIN_NOTE_MS = 10;
/** A click this late is skipped rather than played out of time (as the core Metronome does). */
const MAX_CLICK_LATE_MS = 15;

/** A stretch of playback: perf time `at` plays tick `tick`; a loop starts a new one on every pass. */
interface Segment {
  at: number;
  tick: number;
}

interface Held {
  ch: number;
  pitch: number;
  on: number;
  off: number;
}

/** Event ids sounding at `tick`, for the cursor. */
export function soundingAt(perf: Performance, tick: number): Set<string> {
  const ids = new Set<string>();
  for (const n of perf.notes) {
    if (n.start > tick) break;
    if (n.end > tick)
      for (const id of n.ids) {
        const sp = perf.spans.get(id);
        if (sp && sp[0] <= tick && sp[1] > tick) ids.add(id);
      }
  }
  return ids;
}

/**
 * The events of one press of play, pulled by the scheduler. MIDI note-offs wait here rather than in the scheduler's
 * queue, so at equal times a note-off is handed over before the next note-on of the same pitch.
 */
class Run implements EventSource {
  segs: Segment[] = [];
  /** MIDI notes whose note-on was handed over and whose note-off is not yet past; stop() silences them. */
  held: Held[] = [];
  /** MIDI channels played on, for all-notes-off at stop. */
  channels = new Set<number>();
  private offs: Held[] = [];
  private idx = 0;
  private cidx = 0;
  private finished = false;
  readonly endTick: number;

  constructor(
    readonly perf: Performance,
    readonly opts: PlayOptions,
    start: number,
    private player: Player,
    private onFinish: (t: number) => void,
  ) {
    this.endTick = opts.loop ? opts.loop.to : perf.end;
    this.begin(start, opts.fromTick);
  }

  get done() {
    return this.finished && this.offs.length === 0;
  }

  private begin(at: number, tick: number) {
    this.segs.push({ at, tick });
    const { notes, clicks } = this.perf;
    this.idx = notes.findIndex((n) => n.start >= tick);
    if (this.idx < 0) this.idx = notes.length;
    this.cidx = clicks.findIndex((c) => c.at >= tick);
    if (this.cidx < 0) this.cidx = clicks.length;
  }

  private timeOf(tick: number): number {
    const seg = this.segs[this.segs.length - 1];
    const tempo = this.perf.tempo;
    return seg.at + tickToMs(tick, tempo) - tickToMs(seg.tick, tempo);
  }

  /** The segment playing at `now`. */
  segAt(now: number): Segment {
    let i = this.segs.length - 1;
    while (i > 0 && this.segs[i].at > now) i--;
    if (i > 0) this.segs.splice(0, i); // earlier passes are over
    return this.segs[0];
  }

  pull(before: number): ScheduledEvent[] {
    const out: ScheduledEvent[] = [];
    const { notes, clicks } = this.perf;
    const { output, loop } = this.opts;
    const end = this.endTick;
    while (!this.finished) {
      while (this.idx < notes.length && notes[this.idx].start < end) {
        const n = notes[this.idx];
        const t = this.timeOf(n.start);
        if (t >= before) break;
        const off = Math.max(t + MIN_NOTE_MS, this.timeOf(Math.min(n.end, end)));
        if (output) {
          const ch = n.channel & 15;
          this.flushOffs(out, t, output);
          out.push({ t, output, data: [0x90 | ch, n.pitch, Math.max(1, n.vel)] });
          const h = { ch, pitch: n.pitch, on: t, off };
          this.offs.push(h);
          this.held.push(h);
          this.channels.add(ch);
        } else {
          const sound = this.player.sound;
          out.push({ t, call: (at) => (n.drum ? sound.drum(n.pitch, n.vel, at) : sound.note(n.pitch, n.vel, at, off - at, n.pitch < 48)) });
        }
        this.idx++;
      }
      while (this.cidx < clicks.length && clicks[this.cidx].at < end) {
        const c = clicks[this.cidx];
        const t = this.timeOf(c.at);
        if (t >= before) break;
        out.push({
          t,
          call: (at) => {
            // Read on each click, so switching the metronome during playback takes effect at once.
            if (!this.player.metronome || this.player.scheduler.now() - at > MAX_CLICK_LATE_MS) return;
            this.player.sound.click(at, c.accent);
          },
        });
        this.cidx++;
      }
      const notesLeft = this.idx < notes.length && notes[this.idx].start < end;
      const clicksLeft = this.cidx < clicks.length && clicks[this.cidx].at < end;
      const endT = this.timeOf(end);
      if (notesLeft || clicksLeft || endT >= before) break;
      // An empty loop range would start pass after pass at the same time.
      if (loop && endT > this.segs[this.segs.length - 1].at) this.begin(endT, loop.from);
      else {
        this.finished = true;
        out.push({ t: endT, call: (t) => this.onFinish(t) });
      }
    }
    if (output) this.flushOffs(out, before, output);
    const now = this.player.scheduler.now();
    this.held = this.held.filter((h) => h.off >= now);
    return out.sort((a, b) => a.t - b.t);
  }

  /** Move the note-offs due before `t` into `out`, ahead of anything else at the same time. */
  private flushOffs(out: ScheduledEvent[], t: number, output: MidiOutputPort) {
    if (!this.offs.some((h) => h.off <= t)) return;
    const due = this.offs.filter((h) => h.off <= t).sort((a, b) => a.off - b.off);
    this.offs = this.offs.filter((h) => h.off > t);
    for (const h of due) out.push({ t: h.off, output, data: [0x80 | h.ch, h.pitch, 0] });
  }
}

export class Player {
  /** Click on every beat while playing (can be switched during playback). */
  metronome = false;
  private run: Run | null = null;
  private handle: ScheduleHandle | null = null;
  private endTimer: (() => void) | null = null;

  constructor(
    readonly scheduler: Scheduler,
    readonly sound: PlayerSound,
  ) {}

  get playing() {
    return this.run !== null;
  }

  play(perf: Performance, opts: PlayOptions) {
    this.stop();
    const run: Run = new Run(perf, opts, this.scheduler.now() + LEAD_MS, this, (t) => {
      // The scheduler runs this up to its look-ahead early; the end is reported at the end itself.
      this.endTimer = this.scheduler.clock.at(t, () => {
        if (this.run !== run) return;
        this.stop();
        opts.onEnd();
      });
    });
    this.run = run;
    this.handle = this.scheduler.add(run);
  }

  /** The tick being heard now. */
  currentTick(): number {
    const run = this.run;
    if (!run) return 0;
    const now = this.scheduler.now();
    const seg = run.segAt(now);
    const tempo = run.perf.tempo;
    return msToTick(tickToMs(seg.tick, tempo) + Math.max(0, now - seg.at), tempo);
  }

  /**
   * Cancels only this playback's events: the scheduler keeps running for the metronome and anyone else. Notes already
   * handed to the MIDI port get explicit note-offs, so nothing hangs.
   */
  stop() {
    const run = this.run;
    this.run = null;
    this.handle?.cancel();
    this.handle = null;
    this.endTimer?.();
    this.endTimer = null;
    if (!run) return;
    this.sound.stopAll();
    const output = run.opts.output;
    if (!output) return;
    const now = this.scheduler.now();
    // Drops note-ons still waiting in the port where the browser supports it; that also drops the note-offs of notes
    // already sounding, so every held note gets its note-off again below.
    output.clear();
    for (const h of run.held) {
      // Not before its note-on: where clear() is missing, the note-on still goes out at its time.
      this.scheduler.send(output, [0x80 | h.ch, h.pitch, 0], Math.max(now, h.on));
    }
    for (const ch of run.channels) this.scheduler.send(output, [0xb0 | ch, 123, 0], now); // all notes off
  }
}
