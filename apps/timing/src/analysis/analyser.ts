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

/**
 * Raw data on its way to the worker: the long timestamp arrays as Float64Array columns, whose buffers are
 * transferred rather than copied; `shell` is the raw record with those arrays emptied (a few small fields).
 */
export interface PackedRaw {
  shell: RawData;
  columns: Float64Array<ArrayBuffer>[];
}

/** Pings are four columns (sent, note, velocity, returned); a lost ping's return time is NaN. */
export function packRaw(raw: RawData): PackedRaw {
  const f = (a: readonly number[]) => Float64Array.from(a);
  switch (raw.kind) {
    case 'clock':
      return { shell: { ...raw, pulses: [] }, columns: [f(raw.pulses)] };
    case 'pings': {
      const n = raw.pings.length;
      const cols = [new Float64Array(n), new Float64Array(n), new Float64Array(n), new Float64Array(n)] as const;
      raw.pings.forEach((p, i) => {
        cols[0][i] = p.sent;
        cols[1][i] = p.note;
        cols[2][i] = p.velocity;
        cols[3][i] = p.returned ?? NaN;
      });
      return { shell: { ...raw, pings: [] }, columns: [...cols] };
    }
    case 'follow':
      return { shell: { ...raw, clockSent: [], notes: [] }, columns: [f(raw.clockSent), f(raw.notes)] };
    case 'drift':
      return { shell: { ...raw, a: [], b: [] }, columns: [f(raw.a), f(raw.b)] };
  }
}

export function unpackRaw({ shell, columns: c }: PackedRaw): RawData {
  const arr = (x: Float64Array | undefined) => Array.from(x ?? []);
  switch (shell.kind) {
    case 'clock':
      return { ...shell, pulses: arr(c[0]) };
    case 'pings': {
      const [sent, note, velocity, returned] = c;
      const pings = Array.from({ length: sent?.length ?? 0 }, (_, i) => {
        const r = returned![i]!;
        return { sent: sent![i]!, note: note![i]!, velocity: velocity![i]!, returned: Number.isNaN(r) ? null : r };
      });
      return { ...shell, pings };
    }
    case 'follow':
      return { ...shell, clockSent: arr(c[0]), notes: arr(c[1]) };
    case 'drift':
      return { ...shell, a: arr(c[0]), b: arr(c[1]) };
  }
}

/** Shorter arrays are cheaper to clone than to pack. */
const PACK_MIN = 256;

type Packed = { f64: Float64Array } | { pairs: Float64Array };

const isNumbers = (v: unknown[]): v is number[] => v.every((x) => typeof x === 'number');
const isPairs = (v: unknown[]): v is [number, number][] => v.every((x) => Array.isArray(x) && x.length === 2 && typeof x[0] === 'number' && typeof x[1] === 'number');

/**
 * A result for the trip back: every long array of numbers, or of [time, value] pairs, becomes a Float64Array whose
 * buffer is transferred. Cloning a 400,000-pulse result instead costs about 300 ms on the page's thread.
 */
export function packResult<T>(value: T): { value: unknown; buffers: ArrayBuffer[] } {
  const buffers: ArrayBuffer[] = [];
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) {
      if (v.length >= PACK_MIN && isNumbers(v)) {
        const f64 = Float64Array.from(v);
        buffers.push(f64.buffer);
        return { f64 } satisfies Packed;
      }
      if (v.length >= PACK_MIN && isPairs(v)) {
        const pairs = new Float64Array(v.length * 2);
        v.forEach(([a, b], i) => {
          pairs[2 * i] = a;
          pairs[2 * i + 1] = b;
        });
        buffers.push(pairs.buffer);
        return { pairs } satisfies Packed;
      }
      return v.map(walk);
    }
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return { value: walk(value), buffers };
}

export function unpackResult<T>(value: unknown): T {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      if ('f64' in v && v.f64 instanceof Float64Array) return Array.from(v.f64);
      if ('pairs' in v && v.pairs instanceof Float64Array) {
        const p = v.pairs;
        return Array.from({ length: p.length / 2 }, (_, i) => [p[2 * i]!, p[2 * i + 1]!]);
      }
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    }
    return v;
  };
  return walk(value) as T;
}

export interface AnalyseRequest {
  id: number;
  test: TestId;
  packed: PackedRaw;
  ctx: AnalyseContext;
}

/** `out` is packed with packResult. */
export type AnalyseReply = { id: number; out: unknown } | { id: number; error: string };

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
            else p.resolve(unpackResult<Analysed | null>(e.data.out));
          };
          worker.onerror = (e) => failAll(e.message || e);
        }
        const id = nextId++;
        const packed = packRaw(raw);
        worker.postMessage({ id, test, packed, ctx } satisfies AnalyseRequest, packed.columns.map((c) => c.buffer));
        pending.set(id, { resolve, reject, inline });
      } catch (err) {
        failAll(err);
        void inline();
      }
    });
  };
}
