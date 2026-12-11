/** What wakes the scheduler up to refill its look-ahead. */
export interface TickSource {
  /** Call `onTick` about every `intervalMs` until stopped. Starting again replaces the previous callback. */
  start(intervalMs: number, onTick: () => void): void;
  /** No ticks until the next start(), keeping what is needed to start again cheaply (the scheduler is idle). */
  pause(): void;
  /** No ticks, and release everything (the scheduler is stopped). */
  stop(): void;
}

/** Main-thread timers: throttled to about once a second when the tab is hidden, so only a fallback. */
export function timerTicks(): TickSource {
  let id: ReturnType<typeof setInterval> | null = null;
  const clear = () => {
    if (id !== null) clearInterval(id);
    id = null;
  };
  return {
    start(intervalMs, onTick) {
      clear();
      id = setInterval(onTick, intervalMs);
    },
    pause: clear,
    stop: clear,
  };
}

// Timers inside a dedicated worker keep their rate when the tab is hidden; main-thread timers do not.
const WORKER_SOURCE = 'let id=null;onmessage=(e)=>{if(id!==null)clearInterval(id);id=null;if(e.data>0)id=setInterval(()=>postMessage(0),e.data)}';

/**
 * Ticks from a dedicated worker created from a blob URL (same origin, so it inherits cross-origin isolation).
 * Falls back to main-thread timers where workers are unavailable or refused (for example by a CSP).
 */
// One blob URL per page for the worker source, which never changes. A worker is kept while the scheduler is idle
// (pause), so sparse one-off events do not create a worker each, and ends on stop().
let workerUrl: string | null = null;

export function workerTicks(): TickSource {
  const fallback = timerTicks();
  let worker: Worker | null = null;
  let failed = typeof Worker === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL;
  let current: { intervalMs: number; onTick: () => void } | null = null;

  const useFallback = () => {
    failed = true;
    worker?.terminate();
    worker = null;
    if (current) fallback.start(current.intervalMs, current.onTick);
  };

  const ensureWorker = (): Worker | null => {
    if (failed) return null;
    if (worker) return worker;
    try {
      workerUrl ??= URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'text/javascript' }));
      worker = new Worker(workerUrl);
      worker.onmessage = () => current?.onTick();
      // A refused worker often fails asynchronously rather than throwing here.
      worker.onerror = (e) => {
        e.preventDefault?.();
        useFallback();
      };
    } catch {
      useFallback();
    }
    return worker;
  };

  return {
    start(intervalMs, onTick) {
      current = { intervalMs, onTick };
      const w = ensureWorker();
      if (w) w.postMessage(intervalMs);
      else fallback.start(intervalMs, onTick);
    },
    pause() {
      current = null;
      worker?.postMessage(0);
      fallback.pause();
    },
    stop() {
      current = null;
      worker?.terminate();
      worker = null;
      fallback.stop();
    },
  };
}
