/**
 * The analysis worker's message handler (worker.ts binds it to `self`), kept apart so tests can run it on
 * structured-cloned requests exactly as the worker receives them. Both ways the long arrays travel as transferred
 * Float64Array buffers (packRaw, packResult), so the page never deserialises them element by element.
 */
import { packResult, unpackRaw, type AnalyseReply, type AnalyseRequest } from './analyser';
import { analyse } from './index';

export function handleRequest({ id, test, packed, ctx }: AnalyseRequest): { reply: AnalyseReply; transfer: ArrayBuffer[] } {
  try {
    const { value, buffers } = packResult(analyse(test, unpackRaw(packed), ctx));
    return { reply: { id, out: value }, transfer: buffers };
  } catch (err) {
    return { reply: { id, error: err instanceof Error ? err.message : String(err) }, transfer: [] };
  }
}
