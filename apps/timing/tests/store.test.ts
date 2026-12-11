/** Timing's storage beside core's setups: the setups Timing kept itself are dropped on start, its runs stay. */
import { beforeEach, expect, test } from 'vitest';
import { getSetup, newSetup, saveSetup, storeGet, storeKeys, storePut, updateSetup } from '@miditools/core';
import { runChange, timingEdits } from '../src/setup';
import type { Run } from '../src/types';
import { installFakeIndexedDB } from '../../../tests/fake-indexeddb';
import { dropOwnSetups } from '../src/store/index';

beforeEach(() => {
  installFakeIndexedDB();
});

test('the old setups and current keys are deleted, not moved; run records stay', async () => {
  await storePut('timing', 'setups', '{"schemaVersion":1,"data":[]}');
  await storePut('timing', 'current', '{"schemaVersion":1,"data":"x"}');
  await storePut('timing', 'runs:s1', '{"schemaVersion":1,"data":[]}');
  await dropOwnSetups();
  expect((await storeKeys('timing')).sort()).toEqual(['runs:s1']);
  expect(await storeGet('setups', 'setups')).toBeUndefined();
  // Nothing there to drop is fine too.
  await dropOwnSetups();
});

test('Timing’s edits and a run’s measurements leave what another tool stored in the setup', async () => {
  const stored = { ...newSetup('Studio'), audioLatencyMs: 12.5 };
  await saveSetup(stored, { makeCurrent: true });
  // Timing's copy is older: it never saw the audio latency.
  const mine = { ...stored, audioLatencyMs: undefined, name: 'Studio A', description: 'Scarlett, DIN' };
  await updateSetup(mine.id, timingEdits(mine));
  const run = { setupId: mine.id, hiddenDuringRun: false, browser: 'Chrome 140', result: { test: 'round-trip', sent: 10, lost: 0, median: 6.1 } } as unknown as Run;
  await updateSetup(mine.id, runChange(run)!);
  expect(await getSetup(mine.id)).toMatchObject({ name: 'Studio A', description: 'Scarlett, DIN', roundTripMs: 6.1, audioLatencyMs: 12.5 });
});
