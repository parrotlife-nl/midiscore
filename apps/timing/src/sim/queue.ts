/** A min-heap of timed items; items at the same time come out in the order they went in. Mirrors core's TimeQueue. */
export class TimeQueue<T> {
  private heap: { t: number; seq: number; item: T }[] = [];
  private seq = 0;

  get size() {
    return this.heap.length;
  }

  push(t: number, item: T) {
    const h = this.heap;
    h.push({ t, seq: this.seq++, item });
    let i = h.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!this.less(i, p)) break;
      [h[i], h[p]] = [h[p]!, h[i]!];
      i = p;
    }
  }

  /** Time of the earliest item, or Infinity when empty. */
  peekTime(): number {
    return this.heap.length ? this.heap[0]!.t : Infinity;
  }

  pop(): { t: number; item: T } | undefined {
    const h = this.heap;
    if (!h.length) return undefined;
    const top = h[0]!;
    const last = h.pop()!;
    if (h.length) {
      h[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < h.length && this.less(l, m)) m = l;
        if (r < h.length && this.less(r, m)) m = r;
        if (m === i) break;
        [h[i], h[m]] = [h[m]!, h[i]!];
        i = m;
      }
    }
    return { t: top.t, item: top.item };
  }

  /** Keep only the items for which `keep` is true. */
  filter(keep: (item: T) => boolean) {
    // A sorted array is a valid heap.
    this.heap = this.heap.filter((e) => keep(e.item)).sort((a, b) => a.t - b.t || a.seq - b.seq);
  }

  clear() {
    this.heap = [];
  }

  private less(a: number, b: number) {
    const x = this.heap[a]!;
    const y = this.heap[b]!;
    return x.t < y.t || (x.t === y.t && x.seq < y.seq);
  }
}
