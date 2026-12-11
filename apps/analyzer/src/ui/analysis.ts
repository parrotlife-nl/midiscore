/**
 * The UI's one door to the analysis engine. The engine runs in a Web Worker (proposal §14), so a burst of MIDI or a
 * long file never blocks the page.
 */
import type { FromWorker, ToWorker } from '../engine';

export interface Analysis {
  send(msg: ToWorker): void;
  onMessage: (msg: FromWorker) => void;
}

export function createAnalysis(): Analysis {
  const worker = new Worker(new URL('../engine/worker.ts', import.meta.url), { type: 'module' });
  const a: Analysis = {
    send: (msg) => worker.postMessage(msg),
    onMessage: () => {},
  };
  worker.onmessage = (e: MessageEvent<FromWorker>) => a.onMessage(e.data);
  worker.onerror = (e) => console.error('analysis worker:', e.message);
  return a;
}
