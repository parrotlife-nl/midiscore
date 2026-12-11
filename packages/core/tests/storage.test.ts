import { beforeEach, describe, expect, it } from 'vitest';
import { STORAGE_DB, storeDelete, storeGet, storeKeys, storePut } from '@miditools/core';
import { installFakeIndexedDB, type FakeIndexedDB } from '../../../tests/fake-indexeddb';

let fake: FakeIndexedDB;
beforeEach(() => {
  fake = installFakeIndexedDB();
});

describe('shared storage', () => {
  it('puts, gets, overwrites and deletes a string', async () => {
    expect(await storeGet('score', 'current')).toBeUndefined();
    await storePut('score', 'current', 'a');
    expect(await storeGet('score', 'current')).toBe('a');
    await storePut('score', 'current', 'b');
    expect(await storeGet('score', 'current')).toBe('b');
    await storeDelete('score', 'current');
    expect(await storeGet('score', 'current')).toBeUndefined();
    await storeDelete('score', 'current');
  });

  it('lists the keys of a namespace in sort order', async () => {
    await storePut('timing', 'run:b', '1');
    await storePut('timing', 'run:a', '2');
    await storePut('timing', 'setups', '3');
    expect(await storeKeys('timing')).toEqual(['run:a', 'run:b', 'setups']);
    expect(await storeKeys('practice')).toEqual([]);
  });

  it('keeps namespaces apart, including keys that look like another namespace', async () => {
    await storePut('score', 'k', 'score');
    await storePut('toolbox', 'k', 'toolbox');
    await storePut('shelf', 'score', 'x');
    expect(await storeGet('score', 'k')).toBe('score');
    expect(await storeGet('toolbox', 'k')).toBe('toolbox');
    expect(await storeKeys('score')).toEqual(['k']);
    expect(await storeKeys('shelf')).toEqual(['score']);
    await storeDelete('score', 'k');
    expect(await storeGet('toolbox', 'k')).toBe('toolbox');
  });

  it('uses one database for the whole site', async () => {
    await storePut('score', 'a', '1');
    await storePut('timing', 'a', '1');
    expect([...fake.databases.keys()]).toEqual([STORAGE_DB]);
    expect(STORAGE_DB).toBe('miditools');
  });

  it('rejects when storage is unavailable', async () => {
    fake.failOpen = true;
    await expect(storePut('score', 'a', '1')).rejects.toThrow();
    await expect(storeGet('score', 'a')).rejects.toThrow();
  });
});
