/** Public API of the analysis engine: the UI and the worker use only what is exported here. */
import { AnalysisEngine } from './engine';
import type { EngineInput, EngineOptions, Snapshot } from './types';

export * from './types';
export { AnalysisEngine, emptySnapshot, GHOST_VELOCITY_LT, ACCENT_VELOCITY_GTE } from './engine';
export { fileToInputs, type FileStreamOptions } from './file';
export { drumName } from './drums';

/** Whole-session analysis of a finished stream (the "instant" path for files): same engine, one snapshot at the end. */
export function analyzeEvents(events: EngineInput[], options: Partial<EngineOptions> = {}): Snapshot {
  const engine = new AnalysisEngine({ ...options, window: options.window ?? 'all' });
  engine.push(events);
  return engine.snapshot(events.length ? events[events.length - 1].t : 0);
}
