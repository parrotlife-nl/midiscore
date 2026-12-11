import { beforeEach, describe, expect, it } from 'vitest';
import { onShelfChange, schemaProblems, ShelfError, shelfList, shelfOpen, shelfPut, shelfRemove, shelfRename, storeGet, storePut, type ShelfChange } from '@miditools/core';
import { installFakeIndexedDB } from '../../../tests/fake-indexeddb';

/** A type 1 Standard MIDI File with `tracks` empty tracks, plus `extra` trailing bytes so files differ. */
function smf(tracks = 1, extra: number[] = []): Uint8Array {
  const head = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, tracks, 0x01, 0xe0];
  const track = [0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, 4, 0x00, 0xff, 0x2f, 0x00];
  return new Uint8Array([...head, ...Array.from({ length: tracks }, () => track).flat(), ...extra]);
}

beforeEach(() => {
  installFakeIndexedDB();
});

describe('shared shelf', () => {
  it('puts, lists, opens, renames and removes with exact bytes', async () => {
    const all = Array.from({ length: 256 }, (_, i) => i);
    const data = smf(2, all);
    const e = await shelfPut({ name: ' Groove 1 ', source: 'toolbox', data, note: 'swung' });
    expect(e).toMatchObject({ name: 'Groove 1', source: 'toolbox', bytes: data.length, tracks: 2, note: 'swung' });
    expect(new Date(e.added).toISOString()).toBe(e.added);
    expect(await shelfList()).toEqual([e]);

    const got = await shelfOpen(e.id);
    expect(got!.entry).toEqual(e);
    expect([...got!.data]).toEqual([...data]);

    expect(await shelfRename(e.id, 'Groove 2')).toMatchObject({ id: e.id, name: 'Groove 2' });
    expect((await shelfList())[0]!.name).toBe('Groove 2');
    await expect(shelfRename(e.id, '  ')).rejects.toThrow(ShelfError);

    await shelfRemove(e.id);
    expect(await shelfList()).toEqual([]);
    expect(await shelfOpen(e.id)).toBeNull();
    expect(await storeGet('shelf', `file:${e.id}`)).toBeUndefined();
    await shelfRemove(e.id);
    expect(await shelfRename(e.id, 'x')).toBeNull();
  });

  it('keeps a large file byte for byte', async () => {
    const big = smf(1, Array.from({ length: 200_000 }, (_, i) => (i * 31) & 0xff));
    const e = await shelfPut({ name: 'big', source: 'score', data: big });
    expect((await shelfOpen(e.id))!.data).toEqual(big);
  });

  it('lists newest first, also for puts in the same millisecond', async () => {
    const a = await shelfPut({ name: 'a', source: 'score', data: smf() });
    const b = await shelfPut({ name: 'b', source: 'analyzer', data: smf() });
    const [c] = await Promise.all([shelfPut({ name: 'c', source: 'practice', data: smf() })]);
    expect((await shelfList()).map((e) => e.id)).toEqual([c!.id, b.id, a.id]);
  });

  it('keeps every entry when puts run at the same time', async () => {
    await Promise.all(['a', 'b', 'c', 'd'].map((name) => shelfPut({ name, source: 'toolbox', data: smf() })));
    expect((await shelfList()).map((e) => e.name).sort()).toEqual(['a', 'b', 'c', 'd']);
  });

  it('carries device and slot for Librarian files', async () => {
    const e = await shelfPut({ name: 'Pattern A01', source: 'librarian', data: smf(), device: { profile: 'tr8s', alias: 'Studio TR' }, slot: 'A01' });
    expect((await shelfList())[0]).toMatchObject({ device: { profile: 'tr8s', alias: 'Studio TR' }, slot: 'A01', id: e.id });
    await expect(shelfPut({ name: 'x', source: 'librarian', data: smf(), slot: 'A01' })).rejects.toThrow(/slot: only together with device/);
    await expect(shelfPut({ name: 'x', source: 'librarian', data: smf(), device: { profile: 'TR 8S' } })).rejects.toThrow(ShelfError);
  });

  it('refuses data that is not a Standard MIDI File, and bad metadata', async () => {
    await expect(shelfPut({ name: 'x', source: 'score', data: new TextEncoder().encode('MThd but not really') })).rejects.toThrow(/not a Standard MIDI File|broken MIDI header/);
    await expect(shelfPut({ name: 'x', source: 'score', data: new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]) })).rejects.toThrow(/not a Standard MIDI File/);
    await expect(shelfPut({ name: 'x', source: 'score', data: new Uint8Array(3) })).rejects.toThrow(ShelfError);
    await expect(shelfPut({ name: '', source: 'score', data: smf() })).rejects.toThrow(/name/);
    await expect(shelfPut({ name: 'x', source: 'timing' as never, data: smf() })).rejects.toThrow(/source/);
    expect(await shelfList()).toEqual([]);
  });

  it('refuses an index or file of another schema version, and leaves it alone', async () => {
    const e = await shelfPut({ name: 'a', source: 'score', data: smf() });
    const file = JSON.parse((await storeGet('shelf', `file:${e.id}`))!);
    await storePut('shelf', `file:${e.id}`, JSON.stringify({ ...file, schemaVersion: 2 }));
    await expect(shelfOpen(e.id)).rejects.toThrow(/schema version 2\); this version reads version 1 only/);

    const index = JSON.parse((await storeGet('shelf', 'index'))!);
    const v2 = JSON.stringify({ ...index, schemaVersion: 2 });
    await storePut('shelf', 'index', v2);
    await expect(shelfList()).rejects.toThrow(/schema version 2\); this version reads version 1 only/);
    await expect(shelfPut({ name: 'b', source: 'score', data: smf() })).rejects.toThrow(ShelfError);
    expect(await storeGet('shelf', 'index')).toBe(v2);
  });

  it('stores an index that matches shelf.schema.json', async () => {
    await shelfPut({ name: 'a', source: 'librarian', data: smf(), device: { profile: 'tr8' }, slot: 'Pattern 3' });
    expect(schemaProblems(JSON.parse((await storeGet('shelf', 'index'))!), 'shelf.schema.json')).toEqual([]);
  });

  it('tells listeners in this tab and in other tabs', async () => {
    const here: ShelfChange[] = [];
    const off = onShelfChange((c) => here.push(c));
    const other = new BroadcastChannel('miditools-shelf');
    const there: ShelfChange[] = [];
    other.onmessage = (ev) => there.push(ev.data as ShelfChange);

    const e = await shelfPut({ name: 'a', source: 'score', data: smf() });
    await shelfRename(e.id, 'b');
    await shelfRemove(e.id);
    const expected = [{ type: 'put', id: e.id }, { type: 'rename', id: e.id }, { type: 'remove', id: e.id }];
    expect(here).toEqual(expected);
    await expect.poll(() => there).toEqual(expected);

    // A change made in another tab reaches this tab's listeners.
    other.postMessage({ type: 'put', id: 'elsewhere' });
    await expect.poll(() => here.length).toBe(4);
    expect(here[3]).toEqual({ type: 'put', id: 'elsewhere' });

    off();
    await shelfPut({ name: 'c', source: 'score', data: smf() });
    expect(here).toHaveLength(4);
    other.close();
  });
});
