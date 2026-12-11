/**
 * General MIDI level 1 percussion names by note number (channel 10). Written for this project and dedicated to the
 * public domain (CC0); stands in until core's shared vocabulary provides drum names.
 */
const NAMES = [
  'Acoustic Bass Drum', 'Bass Drum 1', 'Side Stick', 'Acoustic Snare', 'Hand Clap', 'Electric Snare', 'Low Floor Tom',
  'Closed Hi-Hat', 'High Floor Tom', 'Pedal Hi-Hat', 'Low Tom', 'Open Hi-Hat', 'Low-Mid Tom', 'Hi-Mid Tom',
  'Crash Cymbal 1', 'High Tom', 'Ride Cymbal 1', 'Chinese Cymbal', 'Ride Bell', 'Tambourine', 'Splash Cymbal',
  'Cowbell', 'Crash Cymbal 2', 'Vibraslap', 'Ride Cymbal 2', 'Hi Bongo', 'Low Bongo', 'Mute Hi Conga',
  'Open Hi Conga', 'Low Conga', 'High Timbale', 'Low Timbale', 'High Agogo', 'Low Agogo', 'Cabasa', 'Maracas',
  'Short Whistle', 'Long Whistle', 'Short Guiro', 'Long Guiro', 'Claves', 'Hi Wood Block', 'Low Wood Block',
  'Mute Cuica', 'Open Cuica', 'Mute Triangle', 'Open Triangle',
];
const FIRST = 35;

/** GM name of a drum note, or undefined outside the GM drum set (35–81). */
export const gmDrumName = (note: number): string | undefined => NAMES[note - FIRST];

/** A drum note for people: "42 Closed Hi-Hat", or "note 90" outside the GM set. */
export const drumLabel = (note: number): string => (gmDrumName(note) ? `${note} ${gmDrumName(note)}` : `note ${note}`);
