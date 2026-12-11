/**
 * Per-device hints (Timing §12) from the `timing` section of a device profile, found by the name of a chosen port.
 * The generic hint per test stays; these lines add what is specific to the device.
 */
import { profileLoader, type DeviceProfile, type ProfileIndexEntry, type ProfileLoader, type ProfileTiming } from '@miditools/core';
import type { TestId } from './types';

export interface DeviceHint {
  /** Manufacturer and model, as the profile names them. */
  device: string;
  /** The port the profile was matched by. */
  port: string;
  lines: string[];
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** The profile whose model the port name contains; the longest model wins ("TR-8S" over "TR-8"). Only profiles with timing data. */
export function profileForPort(portName: string, entries: readonly ProfileIndexEntry[]): ProfileIndexEntry | null {
  const port = norm(portName);
  let best: ProfileIndexEntry | null = null;
  for (const e of entries) {
    const model = norm(e.model);
    if (!e.known.timing || model.length < 3 || !port.includes(model)) continue;
    if (!best || model.length > norm(best.model).length) best = e;
  }
  return best;
}

/** The profile's timing lines that matter for this test, without TODO placeholders. Loopback tests have none. */
export function hintLines(test: TestId, t: ProfileTiming): string[] {
  if (test === 'self-test' || test === 'own-clock') return [];
  const lines: string[] = [];
  if ((test === 'clock-follow' || test === 'drift') && t.follow_clock) lines.push(`Following clock: ${t.follow_clock}`);
  if ((test === 'clock-follow' || test === 'drift') && t.send_notes) lines.push(`Sending notes: ${t.send_notes}`);
  if (t.ports) lines.push(`Ports: ${t.ports}`);
  lines.push(...(t.hints ?? []));
  return lines.filter((l) => !/(^|: )TODO\b/.test(l));
}

/** Loads the profile index once and profiles on demand; a failure leaves only the generic hints. */
export class DeviceHints {
  private entries: Promise<ProfileIndexEntry[]> | null = null;

  constructor(private loader: ProfileLoader = profileLoader()) {}

  async forPorts(test: TestId, ports: { name: string }[]): Promise<DeviceHint[]> {
    try {
      this.entries ??= this.loader.index().then((i) => i.profiles);
      const entries = await this.entries;
      const out: DeviceHint[] = [];
      const seen = new Set<string>();
      for (const p of ports) {
        const e = profileForPort(p.name, entries);
        if (!e || seen.has(e.id)) continue;
        seen.add(e.id);
        const profile: DeviceProfile = await this.loader.profile(e.id);
        const lines = profile.timing ? hintLines(test, profile.timing) : [];
        if (lines.length) out.push({ device: `${e.manufacturer} ${e.model}`, port: p.name, lines });
      }
      return out;
    } catch (err) {
      this.entries = null;
      console.error('Timing: device hints could not be loaded', err);
      return [];
    }
  }
}
