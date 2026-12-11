/** Batch runs off the main thread (proposal §14), so the page stays responsive during hundreds of files. */
import { ProfileCache, stepDevices } from '../devices';
import type { Recipe } from '../types';
import { runBatch, type BatchInput, type FileReport } from './run';

export type WorkerRequest = { files: BatchInput[]; recipe: Recipe; dry: boolean };
export type WorkerMessage = { type: 'progress'; done: number; total: number; name: string } | { type: 'done'; reports: FileReport[] } | { type: 'error'; message: string };

const post = (m: WorkerMessage, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer);

self.onmessage = async (e: MessageEvent<WorkerRequest>) => {
  try {
    const { files, recipe, dry } = e.data;
    // The device profiles the recipe names, fetched once before the first file.
    const ctx = new ProfileCache();
    await ctx.ensure(stepDevices(recipe.steps));
    const reports = runBatch(files, recipe, { dry, ctx, onProgress: (done, total, name) => post({ type: 'progress', done, total, name }) });
    post({ type: 'done', reports }, reports.flatMap((r) => r.outputs.flatMap((o) => (o.bytes ? [o.bytes.buffer as ArrayBuffer] : []))));
  } catch (err) {
    post({ type: 'error', message: (err as Error).message });
  }
};
