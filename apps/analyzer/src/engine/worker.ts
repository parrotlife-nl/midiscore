/** The analysis Web Worker (proposal §14): one live engine, snapshots about 10 times a second while input flows. */
import { AnalysisEngine, analyzeEvents, type FromWorker, type ToWorker } from './index';

interface WorkerScope {
  onmessage: ((e: MessageEvent<ToWorker>) => void) | null;
  postMessage(msg: FromWorker): void;
}
const scope = self as unknown as WorkerScope;

const SNAPSHOT_MS = 100;
/** Keep posting this long after the last input, so held notes and clock-less tails still settle on screen. */
const IDLE_MS = 2000;

const engine = new AnalysisEngine();
let latestInput = 0;
/** Worker clock at the latest input: input timestamps come from the page's clock, which this worker can't read. */
let latestAt = 0;
let timer: ReturnType<typeof setInterval> | null = null;

const now = () => latestInput + (performance.now() - latestAt);
const post = () => scope.postMessage({ type: 'snapshot', snapshot: engine.snapshot(now()) });

function tick(): void {
  post();
  if (performance.now() - latestAt > IDLE_MS && timer) {
    clearInterval(timer);
    timer = null;
  }
}

scope.onmessage = (e) => {
  const msg = e.data;
  switch (msg.type) {
    case 'input':
      if (!msg.events.length) return;
      engine.push(msg.events);
      latestInput = msg.events[msg.events.length - 1].t;
      latestAt = performance.now();
      timer ??= setInterval(tick, SNAPSHOT_MS);
      return;
    case 'options':
      engine.setOptions(msg.options);
      post();
      return;
    case 'reset':
      engine.reset();
      latestInput = 0;
      latestAt = performance.now();
      scope.postMessage({ type: 'snapshot', snapshot: engine.snapshot(0) });
      return;
    case 'analyze-file':
      scope.postMessage({ type: 'file-result', snapshot: analyzeEvents(msg.events, msg.options) });
      return;
  }
};
