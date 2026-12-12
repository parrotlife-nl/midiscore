/**
 * Recognising a device from its Identity Reply (Profiles proposal §4.1, §7 "Test on the device"), against the
 * `identity.identity_reply` pattern of the extension schema: hex bytes, `xx` for any one byte, `..` for any run of
 * bytes (none included).
 */
import { ProfileError } from './schema';
import type { DeviceProfile } from './types';

type Token = number | 'any' | 'run';

function tokens(pattern: string): Token[] {
  const parts = pattern.trim().split(/\s+/);
  return parts.map((t) => {
    if (t === 'xx') return 'any';
    if (t === '..') return 'run';
    if (/^[0-9A-Fa-f]{2}$/.test(t)) return parseInt(t, 16);
    throw new ProfileError(`Not an Identity Reply pattern: ${pattern}`, [`"${t}" is not a hex byte, xx or ..`]);
  });
}

/** Whether `reply` (one whole SysEx message, F0 … F7) matches an `identity_reply` pattern. */
export function matchIdentity(reply: ArrayLike<number>, pattern: string): boolean {
  const pat = tokens(pattern);
  const bytes = Array.from(reply);
  // ok[j]: the pattern so far matches bytes[0..j). One pass per token keeps a pattern with several runs linear per token.
  let ok = bytes.map(() => false).concat(false);
  ok[0] = true;
  for (const t of pat) {
    const next = ok.map(() => false);
    for (let j = 0; j <= bytes.length; j++) {
      if (t === 'run') next[j] = ok[j] || (j > 0 && next[j - 1]);
      else if (j > 0 && ok[j - 1]) next[j] = t === 'any' || bytes[j - 1] === t;
    }
    ok = next;
  }
  return ok[bytes.length];
}

/** The first profile whose `identity_reply` pattern matches `reply`, or null. */
export function findByIdentity<P extends Pick<DeviceProfile, 'identity'>>(profiles: readonly P[], reply: ArrayLike<number>): P | null {
  return profiles.find((p) => p.identity.identity_reply !== undefined && matchIdentity(reply, p.identity.identity_reply)) ?? null;
}
