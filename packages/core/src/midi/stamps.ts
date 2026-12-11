/**
 * Puts Web MIDI input timestamps on the performance.now() timeline (Core spec §4.1). On Windows, Chromium stamps
 * input about 20 ms early: a constant offset, measured in the spike as round trips of −19.8 ms and handlers running
 * 21.9 ms after their own timestamp. A message cannot be handled before it arrived, so the smallest
 * (handler time − timestamp) seen on a port bounds the offset; when that bound is clearly off (more than
 * OFFSET_LIMIT_MS, or negative: stamped in the future), it is added to every timestamp of that port. A correct
 * browser's smallest delay is a fraction of a millisecond and is left alone.
 */
export const OFFSET_LIMIT_MS = 2;
/**
 * Messages seen before a positive offset is trusted. One slow handler (a busy page) on a correct browser would
 * otherwise read as an offset until a prompt message arrives; a real offset shows on every message alike.
 * A negative delay is wrong on its own and is corrected at once.
 */
export const SETTLE_MESSAGES = 8;

export class StampMapper {
  /** Smallest handler time − timestamp so far; Infinity before the first message. */
  private minDelay = Infinity;
  private seen = 0;
  /** Last time handed out: while the minimum settles the offset shrinks, and mapped times must not step back. */
  private last = -Infinity;

  /** The offset added to timestamps now (0 while the port looks right). */
  get offset(): number {
    const d = this.minDelay;
    if (d < 0) return d;
    return d > OFFSET_LIMIT_MS && this.seen >= SETTLE_MESSAGES ? d : 0;
  }

  /** The performance.now() time of a message stamped `timeStamp` and handled at `now`. */
  map(timeStamp: number, now: number): number {
    // A missing or zero stamp (some drivers) means "now".
    let t = now;
    if (timeStamp > 0) {
      this.seen++;
      this.minDelay = Math.min(this.minDelay, now - timeStamp);
      t = Math.min(timeStamp + this.offset, now);
    }
    this.last = Math.max(this.last, t);
    return this.last;
  }

  /** Forget what was learnt: a replugged device may come back with another offset. */
  reset() {
    this.minDelay = Infinity;
    this.seen = 0;
    this.last = -Infinity;
  }
}
