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

/**
 * A real profile without its sequencer section, for tests of the "no sequencer data" path that must not depend on
 * which devices have sequencer data in profiles/.
 */
export function withoutSequencer(id: string): DeviceProfile {
  const { sequencer: _s, ...rest } = byId(id);
  return { ...rest, id: `${id}noseq` } as DeviceProfile;
}

/** Like `ctx`, plus `<id>noseq` for each profile without its sequencer section. */
export const noSeqCtx: OpContext = { profile: (id) => (id.endsWith('noseq') ? withoutSequencer(id.slice(0, -5)) : ctx.profile(id)) };
