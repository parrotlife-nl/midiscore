/** Timing's storage beside core's setups: the setups Timing kept itself are dropped on start, its runs stay. */
import { beforeEach, expect, test } from 'vitest';
import { storeGet, storeKeys, storePut } from '@miditools/core';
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
