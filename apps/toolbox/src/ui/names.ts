/** Drum and controller names for the page: the target device's profile when one is chosen, General MIDI otherwise. */
import { ccName, noteName, type DeviceProfile } from '@miditools/core';
import { gmDrumName } from '../ops/gmdrums';

let profile: DeviceProfile | null = null;

export const setNamingProfile = (p: DeviceProfile | null): void => {
  profile = p;
};

/** The sound a drum note plays: the device's name for it, else General MIDI's. */
export const deviceDrumName = (n: number): string | undefined => (profile && noteName(profile, n)) || gmDrumName(n);

/** The device's name for a controller (General MIDI's where the device lists none), or null without a device. */
export const deviceCcName = (cc: number): string | null => (profile ? ccName(profile, cc) : null);
