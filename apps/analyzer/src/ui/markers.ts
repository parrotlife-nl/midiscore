/**
 * Markers (proposal §11): dropped with M at the current bar, an optional short note, and a snapshot of the whole
 * analysis at that moment so the dashboard can show it again as it was. Plain data throughout, so the list goes into
 * exports and the project file as it is.
 */
import type { Snapshot } from '../engine';

export const NOTE_MAX = 80;

export interface Marker {
  /** 1-based, in the order dropped: "Marker 3". */
  id: number;
  bar: number;
  beat: number;
  /** ms on the performance.now() timeline (the snapshot's time). */
  t: number;
  note: string;
  snapshot: Snapshot;
}

export const markerLabel = (m: Pick<Marker, 'id' | 'bar'>) => `Marker ${m.id} · bar ${m.bar}`;

export class Markers {
  list: Marker[] = [];
  private next = 1;

  /** A marker at the snapshot's position; none before a beat grid exists (there is no bar to mark). */
  drop(snap: Snapshot): Marker | null {
    const pos = snap.position;
    if (!pos) return null;
    // A copy: the live snapshot object may be reused for the next update.
    const m: Marker = { id: this.next++, bar: pos.bar, beat: pos.beat, t: snap.t, note: '', snapshot: structuredClone(snap) };
    this.list.push(m);
    return m;
  }

  get(id: number): Marker | undefined {
    return this.list.find((m) => m.id === id);
  }

  setNote(id: number, note: string): Marker | undefined {
    const m = this.get(id);
    if (m) m.note = note.replace(/\s+/g, ' ').trim().slice(0, NOTE_MAX);
    return m;
  }

  clear(): void {
    this.list = [];
    this.next = 1;
  }

  /** The markers of a reopened session; the next one dropped follows the highest id. */
  restore(list: Marker[]): void {
    this.list = [...list];
    this.next = list.reduce((n, m) => Math.max(n, m.id), 0) + 1;
  }

  toJSON():{ markers: Marker[] } {
    return { markers: this.list };
  }
}
