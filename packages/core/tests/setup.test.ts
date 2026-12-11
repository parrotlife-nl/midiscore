import { beforeEach, describe, expect, it } from 'vitest';
import {
  browserName,
  currentSetup,
  getSetup,
  listSetups,
  newSetup,
  onSetupChange,
  osName,
  removeSetup,
  saveSetup,
  setCurrentSetup,
  SetupError,
  storeGet,
  storePut,
  updateSetup,
  type SetupChange,
} from '@miditools/core';
import { installFakeIndexedDB } from '../../../tests/fake-indexeddb';

const CHROME_WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

beforeEach(() => {
  installFakeIndexedDB();
});

describe('setups', () => {
  it('starts empty, saves, lists oldest first, and keeps one current', async () => {
    expect(await listSetups()).toEqual({ setups: [], current: null });
    expect(await currentSetup()).toBeNull();
    const a = newSetup(' Studio ', CHROME_WIN);
    expect(a).toMatchObject({ name: 'Studio', description: '', ports: {}, browser: 'Chrome 131', os: 'Windows', devices: [] });
    await saveSetup(a, { makeCurrent: true });
    const b = await saveSetup(newSetup('Laptop', CHROME_WIN));
    const { setups, current } = await listSetups();
    expect(setups.map((s) => s.name)).toEqual(['Studio', 'Laptop']);
    expect(current).toBe(a.id);
    expect((await currentSetup())!.name).toBe('Studio');
    await setCurrentSetup(b.id);
    expect((await currentSetup())!.name).toBe('Laptop');
    await setCurrentSetup(null);
    expect(await currentSetup()).toBeNull();
    await expect(setCurrentSetup('nope')).rejects.toThrow(SetupError);
  });

  it('stores ports, devices and every measurement, and replaces a setup saved again', async () => {
    const s = newSetup('Rig', CHROME_WIN);
    s.ports = { input: { id: 'in1', name: 'Focusrite In' }, output: { id: 'out1', name: 'Focusrite Out' }, inputB: { id: 'in2', name: 'USB 2' } };
    s.devices = [
      { alias: 'Bass', profile: 'tb3', port: { id: 'out1', name: 'Focusrite Out' }, channel: 2 },
      { alias: 'Drums', profile: 'tr8s', channel: 10, polyphony: 11 },
    ];
    s.floor = { inputMs: 0.02, outputMs: 1 };
    s.roundTripMs = 1.89;
    s.audioLatencyMs = 42;
    await saveSetup(s);
    expect(await getSetup(s.id)).toEqual(s);
    s.name = 'Rig 2';
    await saveSetup(s);
    expect((await listSetups()).setups).toEqual([s]);
  });

  it('updateSetup writes a measurement in place; a missing setup gives null', async () => {
    const s = await saveSetup(newSetup('Rig', CHROME_WIN));
    const got = await updateSetup(s.id, (x) => {
      x.roundTripMs = 3.5;
    });
    expect(got!.roundTripMs).toBe(3.5);
    expect((await getSetup(s.id))!.roundTripMs).toBe(3.5);
    expect(await updateSetup('gone', () => {})).toBeNull();
  });

  it('measurements from two places at once both land', async () => {
    const s = await saveSetup(newSetup('Rig', CHROME_WIN));
    await Promise.all([
      updateSetup(s.id, (x) => { x.roundTripMs = 2; }),
      updateSetup(s.id, (x) => { x.audioLatencyMs = 30; }),
      updateSetup(s.id, (x) => { x.floor = { inputMs: 1 }; }),
    ]);
    expect(await getSetup(s.id)).toMatchObject({ roundTripMs: 2, audioLatencyMs: 30, floor: { inputMs: 1 } });
  });

  it('removing the current setup leaves none current; removing a missing one is fine', async () => {
    const s = await saveSetup(newSetup('Rig', CHROME_WIN), { makeCurrent: true });
    await removeSetup('nope');
    await removeSetup(s.id);
    expect(await listSetups()).toEqual({ setups: [], current: null });
  });

  it('refuses to save a setup with a duplicate alias, a bad channel or an unknown key, and stores nothing', async () => {
    const s = newSetup('Rig', CHROME_WIN);
    s.devices = [{ alias: 'Bass', profile: 'tb3', channel: 1 }, { alias: 'Bass', profile: 'tr8s', channel: 10 }];
    await expect(saveSetup(s)).rejects.toThrow(/two devices are called "Bass"/);
    s.devices = [{ alias: 'Bass', profile: 'tb3', channel: 17 }];
    await expect(saveSetup(s)).rejects.toThrow(SetupError);
    s.devices = [{ alias: 'Bass', profile: 'tb3', channel: 1, colour: 'red' } as never];
    await expect(saveSetup(s)).rejects.toThrow(/unknown key colour/);
    expect(await storeGet('setups', 'setups')).toBeUndefined();
  });

  it('refuses another schema version and a damaged record with a message, never migrating', async () => {
    await storePut('setups', 'setups', JSON.stringify({ app: 'miditools', kind: 'setups', schemaVersion: 2, setups: [] }));
    await expect(listSetups()).rejects.toThrow(/setups schema version 2\); this version reads version 1 only/);
    await storePut('setups', 'setups', '{oops');
    await expect(listSetups()).rejects.toThrow(/damaged/);
    await storePut('setups', 'setups', JSON.stringify({ app: 'miditools', kind: 'setups', schemaVersion: 1, current: 'x', setups: [] }));
    await expect(listSetups()).rejects.toThrow(SetupError);
  });

  it('returns copies: changing what was read changes nothing saved', async () => {
    const s = await saveSetup(newSetup('Rig', CHROME_WIN));
    const read = (await getSetup(s.id))!;
    read.name = 'changed';
    expect((await getSetup(s.id))!.name).toBe('Rig');
  });

  it('tells listeners in this tab about every change', async () => {
    const seen: SetupChange[] = [];
    const off = onSetupChange((c) => seen.push(c));
    const s = await saveSetup(newSetup('Rig', CHROME_WIN));
    await setCurrentSetup(s.id);
    await updateSetup(s.id, (x) => { x.roundTripMs = 1; });
    await removeSetup(s.id);
    off();
    await saveSetup(newSetup('After', CHROME_WIN));
    expect(seen).toEqual([
      { type: 'save', id: s.id },
      { type: 'current', id: s.id },
      { type: 'save', id: s.id },
      { type: 'remove', id: s.id },
    ]);
  });

  it('names browsers and systems from the user agent', () => {
    expect(browserName(CHROME_WIN)).toBe('Chrome 131');
    expect(browserName('Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0')).toBe('Firefox 133');
    expect(browserName(`${CHROME_WIN} Edg/131.0.0.0`)).toBe('Edge 131');
    expect(osName('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)')).toBe('macOS');
    expect(browserName('curl/8')).toBe('Unknown browser');
  });
});
