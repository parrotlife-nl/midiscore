import { describe, expect, test } from 'vitest';
import { generalMidi } from '@miditools/core';
import { defaultChannel, defaultDrumMap } from '@miditools/notation';
import { resolveAll } from '../../../scripts/profiles';
import { deviceOf, drumMapFor, setDevice, type ScoreChannel } from '../src/devices';

const tr8s = resolveAll('profiles').find((p) => p.id === 'tr8s')!;

describe('devices on the channel panel (§5.2)', () => {
  test('General MIDI keeps Score’s default notation layer', () => {
    expect(drumMapFor(generalMidi())).toEqual(defaultDrumMap());
  });

  test('a device’s drum voices take their names from its profile and their place from the same voice on GM', () => {
    const map = drumMapFor(tr8s);
    const at = (note: number) => map.find((e) => e.notes.includes(note));
    // Every TR-8S drum voice is in the map, under the profile's name.
    for (const [, v] of Object.entries(tr8s.voices).filter(([, v]) => v.note !== null)) expect(at(v.note!)?.name).toBe(v.name);
    // The kick, snare and closed hi-hat sit where Score puts GM's (bottom space, middle line, top: §6.7).
    const gm = defaultDrumMap();
    const place = (n: number) => gm.find((e) => e.notes.includes(n))!;
    for (const id of ['kick', 'snare', 'hihat_closed']) {
      const note = tr8s.voices[id].note!;
      const gmNote = { kick: 36, snare: 38, hihat_closed: 42 }[id]!;
      expect([at(note)?.position, at(note)?.head]).toEqual([place(gmNote).position, place(gmNote).head]);
    }
  });

  test('setting the device: a drum voice takes the device’s map; General MIDI clears the field', () => {
    const c: ScoreChannel = defaultChannel(9);
    setDevice(c, tr8s);
    expect(deviceOf(c)).toBe('tr8s');
    expect(c.drumMap).toEqual(drumMapFor(tr8s));
    setDevice(c, generalMidi());
    expect(c.device).toBeUndefined();
    expect(c.drumMap).toEqual(defaultDrumMap());
    const melodic: ScoreChannel = defaultChannel(0);
    const before = melodic.drumMap;
    setDevice(melodic, tr8s);
    expect([melodic.device, melodic.drumMap]).toEqual(['tr8s', before]);
  });
});
