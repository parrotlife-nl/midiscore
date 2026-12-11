/** Meter & bars (proposal §6.3): the bar grid in ticks. */
import type { Meter } from '../model/raw';
import { barTicks } from '../model/music';

/** A meter forced on a range of bars (0-based, inclusive). */
export interface MeterOverride {
  from: number;
  to: number;
  meter?: Meter;
}

export interface Bar {
  index: number;
  start: number;
  length: number;
  meter: Meter;
}

export function buildBars(
  endTick: number,
  defaultMeter: Meter,
  meterMap: { at: number; meter: Meter }[],
  overrides: MeterOverride[],
  minBars = 1,
): Bar[] {
  const bars: Bar[] = [];
  let start = 0;
  let fileMeter = defaultMeter;
  const map = [...meterMap].sort((a, b) => a.at - b.at);
  let mi = 0;
  for (let i = 0; i < 10000; i++) {
    while (mi < map.length && map[mi].at <= start + 1) fileMeter = map[mi++].meter;
    let meter = fileMeter;
    for (const o of overrides) if (o.meter && i >= o.from && i <= o.to) meter = o.meter;
    const length = barTicks(meter);
    if (i >= minBars && start >= endTick - 1) break;
    bars.push({ index: i, start, length, meter });
    start += length;
  }
  return bars;
}

export function barAt(bars: Bar[], tick: number): number {
  let lo = 0;
  let hi = bars.length - 1;
  if (tick < bars[0].start) return 0;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (bars[mid].start <= tick) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}
