/** Device profiles for operations: General MIDI always, others from the step's context (loaded beforehand). */
import { GENERAL_MIDI_ID, generalMidi, type DeviceProfile } from '@miditools/core';
import type { OpContext } from '../types';

/** The profile a step names: General MIDI always, any other from the context. */
export function profileFor(ctx: OpContext | undefined, id: string): DeviceProfile {
  if (id === GENERAL_MIDI_ID) return generalMidi();
  const p = ctx?.profile(id);
  if (!p) throw new Error(`Device “${id}” is unknown or its profile is not loaded.`);
  return p;
}

/** "TR-8S", or "General MIDI". */
export const deviceLabel = (p: DeviceProfile): string => (p.id === GENERAL_MIDI_ID ? 'General MIDI' : p.model);
