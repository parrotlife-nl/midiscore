/** The analysis worker: one request in, one reply out (analyser.ts, handler.ts). */
import type { AnalyseRequest } from './analyser';
import { handleRequest } from './handler';

self.onmessage = (e: MessageEvent<AnalyseRequest>) => {
  const { reply, transfer } = handleRequest(e.data);
  self.postMessage(reply, { transfer });
};
