/** The real resolved device profiles from profiles/, as the build publishes them, for steps that name a device. */
import { join } from 'node:path';
import type { DeviceProfile } from '@miditools/core';
import { resolveAll } from '../../../scripts/profiles';
import type { OpContext } from '../src/types';

const ROOT = decodeURIComponent(new URL('../../..', import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1').replace(/\/$/, '');

export const PROFILES: DeviceProfile[] = resolveAll(join(ROOT, 'profiles'));

export function byId(id: string): DeviceProfile {
  const p = PROFILES.find((x) => x.id === id);
  if (!p) throw new Error(`no profile ${id}`);
  return p;
}

/** Every published profile, as a page has them once loaded. */
export const ctx: OpContext = { profile: (id) => PROFILES.find((p) => p.id === id) };
