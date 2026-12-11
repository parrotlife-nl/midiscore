import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  STORAGE_DB,
  STORAGE_NAMESPACES,
  clearNamespace,
  exportReminder,
  namespaceUsage,
  noteExport,
  requestPersistence,
  storageEstimate,
  storeDelete,
  storeGet,
  storeKeys,
  storePut,
} from '@miditools/core';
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

describe('storage view and export reminders', () => {
  afterEach(() => vi.useRealTimers());
  const DAY = 86_400_000;

  it('measures records and UTF-8 bytes per namespace, every namespace listed', async () => {
    await storePut('timing', 'a', 'abc');
    await storePut('timing', 'b', 'é');
    await storePut('score', 'current', 'x'.repeat(10));
    const u = await namespaceUsage();
    expect(u.map((x) => x.ns)).toEqual([...STORAGE_NAMESPACES]);
    expect(u.find((x) => x.ns === 'timing')).toEqual({ ns: 'timing', records: 2, bytes: 5 });
    expect(u.find((x) => x.ns === 'score')).toEqual({ ns: 'score', records: 1, bytes: 10 });
    expect(u.find((x) => x.ns === 'shelf')).toEqual({ ns: 'shelf', records: 0, bytes: 0 });
  });

  it('does not count the change stamp or export time as records or usage', async () => {
    await storePut('timing', 'a', 'abc');
    await noteExport('timing');
    await storePut('timing', 'b', 'd');
    expect(await storeKeys('timing')).toEqual(['a', 'b']);
    const u = await namespaceUsage();
    expect(u.reduce((s, x) => s + x.records, 0)).toBe(2);
    expect(u.reduce((s, x) => s + x.bytes, 0)).toBe(4);
  });

  it('clears one namespace and leaves the others alone', async () => {
    await storePut('timing', 'a', '1');
    await storePut('timing', 'b', '2');
    await storePut('score', 'current', '3');
    await storePut('toolbox', 'recipes', '4');
    await clearNamespace('timing');
    expect(await storeKeys('timing')).toEqual([]);
    expect(await storeKeys('score')).toEqual(['current']);
    expect(await storeGet('toolbox', 'recipes')).toBe('4');
    expect(await exportReminder('timing')).toEqual({ due: false, lastExport: null, changedSince: false });
  });

  it('is not due with nothing saved, due when saved and never exported', async () => {
    expect(await exportReminder('timing')).toEqual({ due: false, lastExport: null, changedSince: false });
    await storePut('timing', 'run:1', '{}');
    expect(await exportReminder('timing')).toEqual({ due: true, lastExport: null, changedSince: true });
  });

  it('is not due right after an export, nor after a week without changes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-01T12:00:00Z'));
    await storePut('timing', 'run:1', '{}');
    await noteExport('timing');
    expect(await exportReminder('timing')).toEqual({ due: false, lastExport: '2026-01-01T12:00:00.000Z', changedSince: false });
    vi.setSystemTime(Date.now() + 30 * DAY);
    expect((await exportReminder('timing')).due).toBe(false);
  });

  it('is due again once changes since the export are older than `after` days', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-01T12:00:00Z'));
    await storePut('timing', 'run:1', '{}');
    await noteExport('timing');
    await storePut('timing', 'run:2', '{}');
    expect(await exportReminder('timing')).toMatchObject({ due: false, changedSince: true });
    vi.setSystemTime(Date.now() + 6 * DAY);
    expect((await exportReminder('timing')).due).toBe(false);
    expect((await exportReminder('timing', { after: 5 })).due).toBe(true);
    vi.setSystemTime(Date.now() + 1 * DAY);
    expect((await exportReminder('timing')).due).toBe(true);
    await noteExport('timing');
    expect((await exportReminder('timing')).due).toBe(false);
  });

  it('counts a delete as a change, and keeps namespaces apart', async () => {
    await storePut('timing', 'run:1', '{}');
    await storePut('timing', 'run:2', '{}');
    await storePut('score', 'current', '{}');
    await noteExport('timing');
    await noteExport('score');
    await storeDelete('timing', 'run:1');
    expect((await exportReminder('timing')).changedSince).toBe(true);
    expect((await exportReminder('score')).changedSince).toBe(false);
  });

  it('a browser that rejects the persistence request gives false, not an error', async () => {
    const saved = Object.getOwnPropertyDescriptor(globalThis.navigator, 'storage');
    Object.defineProperty(globalThis.navigator, 'storage', {
      value: { persist: () => Promise.reject(new DOMException('denied', 'NotAllowedError')) },
      configurable: true,
    });
    try {
      expect(await requestPersistence()).toBe(false);
    } finally {
      if (saved) Object.defineProperty(globalThis.navigator, 'storage', saved);
      else delete (globalThis.navigator as { storage?: unknown }).storage;
    }
  });

  it('reports no estimate where the browser has none, and never rejects on persistence', async () => {
    const saved = Object.getOwnPropertyDescriptor(globalThis.navigator, 'storage');
    Object.defineProperty(globalThis.navigator, 'storage', { value: undefined, configurable: true });
    try {
      expect(await storageEstimate()).toBeNull();
      expect(await requestPersistence()).toBe(false);
    } finally {
      if (saved) Object.defineProperty(globalThis.navigator, 'storage', saved);
    }
  });
});
