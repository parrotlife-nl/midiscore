/** Page side of the batch worker: one worker per run, ended when the run is done. */
import type { Recipe } from '../types';
import type { BatchInput, FileReport } from './run';
import type { WorkerMessage, WorkerRequest } from './worker';

export function runBatchInWorker(files: BatchInput[], recipe: Recipe, dry: boolean, onProgress?: (done: number, total: number, name: string) => void): Promise<FileReport[]> {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<WorkerMessage>) => {
      const m = e.data;
      if (m.type === 'progress') return onProgress?.(m.done, m.total, m.name);
      w.terminate();
      if (m.type === 'done') resolve(m.reports);
      else reject(new Error(m.message));
    };
    w.onerror = (e) => {
      w.terminate();
      reject(new Error(e.message || 'The batch worker stopped.'));
    };
    // Copies, so the page keeps its own bytes after they are transferred.
    const copies = files.map((f) => ({ name: f.name, bytes: f.bytes.slice() }));
    w.postMessage({ files: copies, recipe, dry } satisfies WorkerRequest, copies.map((f) => f.bytes.buffer as ArrayBuffer));
  });
}
