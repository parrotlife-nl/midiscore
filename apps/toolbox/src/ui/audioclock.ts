/**
 * performance.now() ms → AudioContext time (Core spec §4.2: audio is mapped onto the master clock). The pair from
 * getOutputTimestamp() includes the output latency, which currentTime does not; it jitters a little with every
 * audio callback, so it is smoothed, and a jump (resume, device change) is taken at once.
 */
export type AudioTimeSource = Pick<AudioContext, 'currentTime' | 'state'> & Partial<Pick<AudioContext, 'getOutputTimestamp'>>;

const RESYNC_MS = 20;
const SMOOTHING = 0.1;

export class AudioClock {
  private offset: number | null = null;

  constructor(
    private ctx: AudioTimeSource,
    private now: () => number = () => performance.now(),
  ) {}

  /** The context time (s) at which a sound is heard at performance.now() time `t` (ms). */
  toAudio(t: number): number {
    // Safari has no getOutputTimestamp(): currentTime is the best there is.
    const ts = typeof this.ctx.getOutputTimestamp === 'function' ? this.ctx.getOutputTimestamp() : null;
    if (!ts || this.ctx.state !== 'running' || !ts.performanceTime || ts.contextTime === undefined) {
      this.offset = null;
      return this.ctx.currentTime + (t - this.now()) / 1000;
    }
    const reading = ts.contextTime * 1000 - ts.performanceTime;
    if (this.offset === null || Math.abs(reading - this.offset) > RESYNC_MS) this.offset = reading;
    else this.offset += (reading - this.offset) * SMOOTHING;
    return (t + this.offset) / 1000;
  }
}
