/**
 * Browse (Profiles proposal §7): search the index by maker or model, filter by type, what is known and verification
 * status, without loading a single profile.
 */
import type { DeviceType, ProfileIndex, ProfileIndexEntry, VerificationStatus } from './types';

export interface ProfileFilters {
  /** Exact maker, case ignored. */
  manufacturer?: string;
  /** One type, or any of several. */
  device_type?: DeviceType | readonly DeviceType[];
  /** Only entries with at least one fact at this status. */
  verification?: VerificationStatus;
  /** Only entries that know all of these. */
  known?: readonly (keyof ProfileIndexEntry['known'])[];
}

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Entries whose maker and model contain every word of `query` (case ignored; punctuation too, so "tr8s" finds
 * "TR-8S"), and that pass every filter. Index order is kept; an empty query matches all.
 */
export function searchProfiles(index: ProfileIndex | readonly ProfileIndexEntry[], query = '', filters: ProfileFilters = {}): ProfileIndexEntry[] {
  const entries = 'profiles' in index ? index.profiles : index;
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const types = filters.device_type === undefined ? null : ([] as DeviceType[]).concat(filters.device_type);
  return entries.filter((e) => {
    const text = `${e.manufacturer} ${e.model}`.toLowerCase();
    if (!words.every((w) => text.includes(w) || (plain(w) !== '' && plain(text).includes(plain(w))))) return false;
    if (filters.manufacturer !== undefined && e.manufacturer.toLowerCase() !== filters.manufacturer.toLowerCase()) return false;
    if (types && (!e.device_type || !types.includes(e.device_type))) return false;
    if (filters.verification && !(e.verification ?? []).includes(filters.verification)) return false;
    return (filters.known ?? []).every((k) => e.known[k]);
  });
}
