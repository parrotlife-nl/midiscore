/** Large runs are analysed in a worker, small ones inline, with the same results either way (Timing §14). */
import { describe, expect, test, vi } from 'vitest';
import { inlineAnalyser, rawSamples, workerAnalyser, type AnalyseReply, type AnalyseRequest } from '../src/analysis/analyser';
import { analyse } from '../src/analysis/index';
import type { ClockRaw, PingRaw } from '../src/types';

/** Stands in for the analysis worker: replies on a later task, as a real one does. */
class FakeWorker {
  onmessage: ((e: MessageEvent<AnalyseReply>) => void) | null = null;
  onerror: ((e: ErrorEvent) => void) | null = null;
  received: AnalyseRequest[] = [];
  terminated = false;
  constructor(private mode: 'ok' | 'throws' | 'crashes' = 'ok') {}
  postMessage(req: AnalyseRequest): void {
    this.received.push(req);
    setTimeout(() => {
      if (this.mode === 'crashes') return this.onerror?.({ message: 'worker script failed' } as ErrorEvent);
      const reply: AnalyseReply = this.mode === 'throws' ? { id: req.id, error: 'bad data' } : { id: req.id, out: analyse(req.test, req.raw, req.ctx) };
      this.onmessage?.({ data: reply } as MessageEvent<AnalyseReply>);
    });
  }
  terminate(): void {
    this.terminated = true;
  }
}

/** A clean 120 BPM clock: 48 pulses a second. */
const clock = (n: number): ClockRaw => ({ kind: 'clock', pulses: Array.from({ length: n }, (_, i) => 1000 + (i * 500) / 24), transport: [] });
const ctx = { settings: { length: 'default' as const, bpm: 120 }, floor: { inputMs: 0.01 }, stoppedEarly: false };

describe('analyser', () => {
  test('counts samples per raw kind', () => {
    const pings: PingRaw = { kind: 'pings', pings: [{ sent: 0, note: 60, velocity: 1, returned: 2 }], loadPerSecond: 0, unmatched: 0 };
    expect(rawSamples(clock(5))).toBe(5);
    expect(rawSamples(pings)).toBe(1);
    expect(rawSamples({ kind: 'follow', clockSent: [1, 2], startSent: 0, notes: [3], noteEvery: '16th' })).toBe(3);
    expect(rawSamples({ kind: 'drift', a: [1], b: [2, 3], mode: 'timing' })).toBe(3);
  });

  test('a small run is analysed inline; no worker is made', async () => {
    const make = vi.fn(() => new FakeWorker() as unknown as Worker);
    const a = workerAnalyser(make, 1000);
    expect(await a('clock-stability', clock(999), ctx)).toEqual(await inlineAnalyser('clock-stability', clock(999), ctx));
    expect(make).not.toHaveBeenCalled();
  });

  test('large runs go to one worker and come back the same as inline', async () => {
    const w = new FakeWorker();
    const make = vi.fn(() => w as unknown as Worker);
    const a = workerAnalyser(make, 1000);
    const [x, y] = await Promise.all([a('clock-stability', clock(1000), ctx), a('own-clock', clock(1200), ctx)]);
    expect(make).toHaveBeenCalledTimes(1);
    expect(w.received.map((r) => r.id)).toEqual([1, 2]);
    expect(x).toEqual(analyse('clock-stability', clock(1000), ctx));
    expect(y).toEqual(analyse('own-clock', clock(1200), ctx));
  });

  test('an analysis error in the worker rejects that run', async () => {
    const a = workerAnalyser(() => new FakeWorker('throws') as unknown as Worker, 10);
    await expect(a('clock-stability', clock(20), ctx)).rejects.toThrow('bad data');
  });

  test('a worker that cannot run is dropped: pending and later runs are analysed inline', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const w = new FakeWorker('crashes');
    const make = vi.fn(() => w as unknown as Worker);
    const a = workerAnalyser(make, 10);
    expect(await a('clock-stability', clock(20), ctx)).toEqual(analyse('clock-stability', clock(20), ctx));
    expect(w.terminated).toBe(true);
    expect(await a('clock-stability', clock(30), ctx)).toEqual(analyse('clock-stability', clock(30), ctx));
    expect(make).toHaveBeenCalledTimes(1);
    expect(err).toHaveBeenCalledTimes(1);
    err.mockRestore();
  });

  test('a worker that cannot be made: the run is analysed inline', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const a = workerAnalyser(() => {
      throw new Error('no workers here');
    }, 10);
    expect(await a('clock-stability', clock(20), ctx)).toEqual(analyse('clock-stability', clock(20), ctx));
    err.mockRestore();
  });
});
