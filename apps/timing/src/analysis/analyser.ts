/**
 * Where a run's statistics are computed (Timing §14): small runs inline, large ones in a Web Worker so the page stays
 * responsive while a long run is analysed. Runners and import both go through an Analyser.
 */
import type { Judgement, RawData, TestId, TestResult } from '../types';
import { analyse, type AnalyseContext } from './index';

export interface Analysed {
  result: TestResult;
  judgement: Judgement;
}

export type Analyser = (test: TestId, raw: RawData, ctx: AnalyseContext) => Promise<Analysed | null>;

/** From this many samples a run is analysed in the worker; below it, posting the data costs more than it saves. */
export const WORKER_MIN_SAMPLES = 20_000;

export function rawSamples(raw: RawData): number {
  switch (raw.kind) {
    case 'clock':
      return raw.pulses.length;
    case 'pings':
      return raw.pings.length;
    case 'follow':
      return raw.clockSent.length + raw.notes.length;
    case 'drift':
      return raw.a.length + raw.b.length;
  }
}

export const inlineAnalyser: Analyser = async (test, raw, ctx) => analyse(test, raw, ctx);

export interface AnalyseRequest {
  id: number;
  test: TestId;
  raw: RawData;
  ctx: AnalyseContext;
}

export type AnalyseReply = { id: number; out: Analysed | null } | { id: number; error: string };

/**
 * Large runs go to one worker, made on first use and kept for the page. If the worker cannot start or fails,
 * the run is analysed inline instead: the result is the same, only the page waits for it.
 */
export function workerAnalyser(makeWorker: () => Worker, minSamples = WORKER_MIN_SAMPLES): Analyser {
  let worker: Worker | null = null;
  let broken = false;
  let nextId = 1;
  const pending = new Map<number, { resolve: (a: Analysed | null) => void; reject: (e: Error) => void; inline: () => void }>();

  const failAll = (why: unknown) => {
    console.error('Timing: the analysis worker failed; analysing on the page instead', why);
    broken = true;
    worker?.terminate();
    worker = null;
    for (const p of pending.values()) p.inline();
    pending.clear();
  };

  return (test, raw, ctx) => {
    if (broken || rawSamples(raw) < minSamples) return inlineAnalyser(test, raw, ctx);
    return new Promise<Analysed | null>((resolve, reject) => {
      const inline = () => inlineAnalyser(test, raw, ctx).then(resolve, reject);
      try {
        if (!worker) {
          worker = makeWorker();
          worker.onmessage = (e: MessageEvent<AnalyseReply>) => {
            const p = pending.get(e.data.id);
            if (!p) return;
            pending.delete(e.data.id);
            if ('error' in e.data) p.reject(new Error(e.data.error));
            else p.resolve(e.data.out);
          };
          worker.onerror = (e) => failAll(e.message || e);
        }
        const id = nextId++;
        worker.postMessage({ id, test, raw, ctx } satisfies AnalyseRequest);
        pending.set(id, { resolve, reject, inline });
      } catch (err) {
        failAll(err);
        void inline();
      }
    });
  };
}
