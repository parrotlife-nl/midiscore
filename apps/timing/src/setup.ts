/**
 * The setup model, kept local until core has the shared one (Core spec §3, §4.3). Everything that creates a setup or
 * writes what a run measured into it goes through here, so moving to core's model touches this file only.
 */
import * as store from './store/index';
import type { Run, Setup } from './types';
import { browserName, osName } from './ui/format';

export function newSetup(name: string): Setup {
  return { id: store.newId(), name, description: '', ports: {}, browser: browserName(), os: osName(), created: new Date().toISOString() };
}

/** The setup an imported run names when this browser does not have it yet. */
export function importedSetup(run: Run): Setup {
  return { id: run.setupId, name: run.setupName, description: 'Imported', ports: { ...run.ports }, browser: run.browser, os: '', floor: run.floor, created: new Date().toISOString() };
}

/** What a valid run tells about its setup: a self-test sets the floor, a round trip the latency (Timing §6.3, §7). */
export function recordRun(setup: Setup, run: Run): void {
  if (run.hiddenDuringRun) return;
  if (run.result.test === 'self-test') {
    setup.floor = { inputMs: run.result.input.floorMs, ...(run.result.output ? { outputMs: run.result.output.floorMs } : {}) };
    setup.browser = run.browser;
  }
  if (run.result.test === 'round-trip' && run.result.sent > run.result.lost) setup.roundTripMs = run.result.median;
}

/** The setup's median MIDI round trip, when a round trip has been measured. */
export const roundTripMs = (setup: Setup): number | undefined => setup.roundTripMs;
