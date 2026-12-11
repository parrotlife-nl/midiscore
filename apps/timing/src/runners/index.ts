/** One runner per test, and the planned duration the UI shows before a run starts. */
import type { TestId, TestSettings } from '../types';
import type { Runner } from './api';
import { clockDurationMs, clockStabilityRunner, ownClockRunner } from './clock';
import { LEAD_MS } from './common';
import { driftDurationMs, driftRunner } from './drift';
import { clockFollowRunner, followDurationMs } from './follow';
import { roundTripDurationMs, roundTripRunner } from './roundtrip';
import { SELF_TEST_MS, selfTestRunner } from './selftest';

export const RUNNERS: Record<TestId, Runner> = {
  'self-test': selfTestRunner,
  'clock-stability': clockStabilityRunner,
  'clock-follow': clockFollowRunner,
  'round-trip': roundTripRunner,
  drift: driftRunner,
  'own-clock': ownClockRunner,
};

/** Planned run length in ms. Self-test: the full length with a loopback (it ends sooner without one). */
export function plannedDuration(test: TestId, settings: TestSettings): number {
  switch (test) {
    case 'self-test':
      return SELF_TEST_MS;
    case 'clock-stability':
      return clockDurationMs(settings.length);
    case 'own-clock':
      return LEAD_MS + clockDurationMs(settings.length);
    case 'round-trip':
      return roundTripDurationMs(settings.length);
    case 'clock-follow':
      return followDurationMs(settings.length);
    case 'drift':
      return driftDurationMs(settings.length);
  }
}

export { pingCount, pingKey } from './roundtrip';
