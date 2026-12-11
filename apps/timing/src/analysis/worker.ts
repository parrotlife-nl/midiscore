/** The analysis worker: one request in, one reply out (analyser.ts). */
import type { AnalyseReply, AnalyseRequest } from './analyser';
import { analyse } from './index';

self.onmessage = (e: MessageEvent<AnalyseRequest>) => {
  const { id, test, raw, ctx } = e.data;
  let reply: AnalyseReply;
  try {
    reply = { id, out: analyse(test, raw, ctx) };
  } catch (err) {
    reply = { id, error: err instanceof Error ? err.message : String(err) };
  }
  self.postMessage(reply);
};
