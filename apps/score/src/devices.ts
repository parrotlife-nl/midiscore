/**
 * Devices on the channel panel (proposal §5.2): each channel names the device that plays it, and a drum channel's
 * voices and their names come from that device's profile (General MIDI when none is set). Score keeps its own
 * notation layer per voice (staff position, notehead, §6.7); a device's voice takes the place Score's default layer
 * gives the same voice on General MIDI, so a TR-8S kick sits where a GM kick does.
 */
import {
  FALLBACK_DRUM,
  defaultDrumMap,
  type ChannelSettings,
  type DrumMapEntry,
} from '@miditools/notation';
import { GENERAL_MIDI_ID, closestVoice, drumVoices, generalMidi, voiceNote, type DeviceProfile } from '@miditools/core';

/**
 * A channel with the device that plays it: a profile id; General MIDI when absent. Kept here until notation's
 * ChannelSettings carries it (asked of Core in #8); the project file already keeps it, as channels allow more fields.
 */
export type ScoreChannel = ChannelSettings & { device?: string };

export const deviceOf = (c: ScoreChannel): string => c.device ?? GENERAL_MIDI_ID;

/** The notation layer for a drum channel played by `p`: one entry per drum voice, in note order. */
export function drumMapFor(p: DeviceProfile): DrumMapEntry[] {
  const voices = drumVoices(p);
  // General MIDI's own drum map is Score's default layer, names included.
  if (p.id === GENERAL_MIDI_ID || !voices.length) return defaultDrumMap();
  const gm = generalMidi();
  const layer = defaultDrumMap();
  return voices.map(([id, v]) => {
    const gmVoice = closestVoice(gm, id);
    const gmNote = gmVoice ? voiceNote(gm, gmVoice) : null;
    const place = layer.find((e) => gmNote !== null && e.notes.includes(gmNote)) ?? FALLBACK_DRUM;
    return { ...place, notes: [v.note!], name: v.name };
  });
}

/** Sets the channel's device; a drum channel takes the device's voices. */
export function setDevice(c: ScoreChannel, p: DeviceProfile): void {
  if (p.id === GENERAL_MIDI_ID) delete c.device;
  else c.device = p.id;
  if (c.drum) c.drumMap = drumMapFor(p);
}
