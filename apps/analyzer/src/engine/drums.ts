/** Drum instruments on channel 10: names as the fixtures use them (GM note numbers, as TR-8S-style machines send). */

const NAMES: Record<number, string> = {
  35: 'kick',
  36: 'kick',
  37: 'rimshot',
  38: 'snare',
  39: 'clap',
  40: 'snare',
  41: 'tom_low',
  42: 'hihat_closed',
  43: 'tom_low',
  44: 'hihat_pedal',
  45: 'tom_mid',
  46: 'hihat_open',
  47: 'tom_mid',
  48: 'tom_high',
  49: 'crash',
  50: 'tom_high',
  51: 'ride',
  53: 'ride_bell',
  54: 'tambourine',
  56: 'cowbell',
  57: 'crash',
  59: 'ride',
};

export const drumName = (note: number): string => NAMES[note] ?? `note ${note}`;

/** Instrument families whose hits can form a flam with each other (a clap just before the snare counts). */
const FAMILY: Record<number, string> = {
  35: 'kick', 36: 'kick',
  37: 'snare', 38: 'snare', 39: 'snare', 40: 'snare',
  41: 'tom', 43: 'tom', 45: 'tom', 47: 'tom', 48: 'tom', 50: 'tom',
  42: 'hat', 44: 'hat', 46: 'hat',
  49: 'cymbal', 51: 'cymbal', 52: 'cymbal', 53: 'cymbal', 55: 'cymbal', 57: 'cymbal', 59: 'cymbal',
};

export const relatedDrums = (a: number, b: number): boolean => a === b || (FAMILY[a] !== undefined && FAMILY[a] === FAMILY[b]);

export const DRUM_CHANNEL = 10;
