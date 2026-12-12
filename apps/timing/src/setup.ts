/**
 * Timing's side of the shared setup model (Core spec §4.3): the setup an imported run brings, and what a run measures
 * about its setup. Core keeps the setups; Timing writes measurements through updateSetup, under core's lock.
 */
import { newSetup, type Setup } from '@miditools/core';
import type { Run } from './types';

/** The setup an imported run names when this browser does not have it yet. */
export function importedSetup(run: Run): Setup {
  const s = newSetup(run.setupName);
  s.id = run.setupId;
  s.description = 'Imported';
  s.ports = { ...run.ports };
  s.browser = run.browser;
  s.os = '';
  s.floor = run.floor;
  return s;
}

/** Copies the fields Timing edits into the saved setup; the rest (another tool's audio latency, devices) stays. */
export function timingEdits(setup: Setup): (s: Setup) => void {
  const { name, description, ports, browser } = setup;
  return (s) => void Object.assign(s, { name, description, ports, browser });
}

/**
 * What a valid run tells about its setup: a self-test sets the floor and browser, a round trip the latency
 * (Timing §6.3, §7). Null when the run tells nothing; the change goes to updateSetup and to the page's copy alike.
 */
export function runChange(run: Run): ((s: Setup) => void) | null {
  if (run.hiddenDuringRun) return null;
  const r = run.result;
  if (r.test === 'self-test') {
    return (s) => {
      s.floor = { inputMs: r.input.floorMs, ...(r.output ? { outputMs: r.output.floorMs } : {}) };
      s.browser = run.browser;
    };
  }
  if (r.test === 'round-trip' && r.sent > r.lost) return (s) => void (s.roundTripMs = r.median);
  return null;
}
