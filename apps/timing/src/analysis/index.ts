/**
 * Analysis entry points: raw samples → result + judgement, pure functions. `analyse` re-analyses a stored run from
 * its raw data (Timing §9), e.g. after the statistics change.
 */
import type { SetupFloor } from '@miditools/core';
import type { Judgement, RawData, TestId, TestResult, TestSettings } from '../types';
import { analyzeClock } from './clock';
import { analyzeDrift } from './drift';
import { analyzeFollow } from './follow';
import { analyzePings } from './roundtrip';

export { analyzeClock, classifyPulses, type PulseClassification } from './clock';
export { analyzePings, matchPings, MATCH_WINDOW_MS, type Ping, type ReturnedNote } from './roundtrip';
export { analyzeFollow, expectedPositions, tempoChangeResponse } from './follow';
export { analyzeDrift, pairBeats, musicianLine } from './drift';
export { inputPrecision, outputScheduling } from './selftest';
export { part, judgement } from './judge';

/**
 * SetupFloor a test is judged with. Clock follow is measured against Timing's scheduled sends, so the output jitter blurs
 * it too. Round trip and own clock measure the output path itself; in drift both devices hear the same clock, so its
 * jitter cancels.
 */
export function floorFor(test: TestId, floor: SetupFloor): number {
  return test === 'clock-follow' ? Math.max(floor.inputMs, floor.outputMs ?? 0) : floor.inputMs;
}

export interface AnalyseContext {
  settings: TestSettings;
  floor: SetupFloor;
  stoppedEarly: boolean;
  /** Input port name, for advice lines. */
  deviceName?: string;
}

/** Re-analyse raw data. Null for the self-test, whose input part needs event timestamps that are not kept as raw. */
export function analyse(test: TestId, raw: RawData, ctx: AnalyseContext): { result: TestResult; judgement: Judgement } | null {
  const floorMs = floorFor(test, ctx.floor);
  const { stoppedEarly } = ctx;
  switch (raw.kind) {
    case 'clock':
      if (test !== 'clock-stability' && test !== 'own-clock') return null;
      return analyzeClock(raw, { test, bpm: test === 'own-clock' ? (ctx.settings.bpm ?? 120) : ctx.settings.bpm, floorMs, stoppedEarly });
    case 'pings':
      return analyzePings(raw, { floorMs, stoppedEarly });
    case 'follow':
      return analyzeFollow(raw, { floorMs, stoppedEarly, deviceName: ctx.deviceName });
    case 'drift':
      return analyzeDrift(raw, { bpm: ctx.settings.bpm ?? 120, floorMs, stoppedEarly });
  }
}
