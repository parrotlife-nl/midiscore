/**
 * Puts Web MIDI input timestamps on the performance.now() timeline (Core spec §4.1). On Windows, Chromium stamps
 * input about 20 ms early: a constant offset, measured in the spike as round trips of −19.8 ms and handlers running
 * 21.9 ms after their own timestamp. A message cannot be handled before it arrived, so the smallest
 * (handler time − timestamp) seen on a port bounds the offset; when that bound is clearly off (more than
 * OFFSET_LIMIT_MS, or negative: stamped in the future), it is added to every timestamp of that port. A correct
 * browser's smallest delay is a fraction of a millisecond and is left alone.
 */
export const OFFSET_LIMIT_MS = 2;

export class StampMapper {
  /** Smallest handler time − timestamp so far; Infinity before the first message. */
  private minDelay = Infinity;

  /** The offset added to timestamps now (0 while the port looks right). */
  get offset(): number {
    const d = this.minDelay;
    return d === Infinity || (d >= 0 && d <= OFFSET_LIMIT_MS) ? 0 : d;
  }

  /** The performance.now() time of a message stamped `timeStamp` and handled at `now`. */
  map(timeStamp: number, now: number): number {
    // A missing or zero stamp (some drivers) means "now".
    if (!(timeStamp > 0)) return now;
    this.minDelay = Math.min(this.minDelay, now - timeStamp);
    return timeStamp + this.offset;
  }

  /** Forget what was learnt: a replugged device may come back with another offset. */
  reset() {
    this.minDelay = Infinity;
  }
}
