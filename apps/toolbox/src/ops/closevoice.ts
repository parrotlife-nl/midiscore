/**
 * Close sounds: when a device has no sound for a drum voice, the nearest one that keeps the part's role (a snare
 * stays a backbeat, a pedal hi-hat stays a hi-hat). A local stand-in until core's vocabulary has it (#8); the ids are
 * the vocabulary's drum voice ids. Order matters: the first one the device has wins. Stand-ins stay within a family
 * on purpose (no nearest-pitch fallback): a cabasa played as a tom is worse than a cabasa left unmapped and reported.
 */
const CLOSE: Record<string, string[]> = {
  snare_electric: ['snare'],
  rimshot: ['snare'],
  clap: ['snare'],
  tom_floor: ['tom_low', 'tom_mid'],
  tom_low: ['tom_floor', 'tom_mid'],
  tom_mid: ['tom_low', 'tom_hi'],
  tom_hi: ['tom_mid', 'tom_low'],
  hihat_closed: ['hihat_pedal', 'hihat_open'],
  hihat_pedal: ['hihat_closed'],
  china: ['crash'],
  splash: ['crash'],
  ride_bell: ['ride', 'crash'],
  ride: ['crash'],
  crash: ['ride'],
  tambourine: ['hihat_open'],
  maracas: ['hihat_closed'],
  conga_hi: ['tom_hi'],
  conga_low: ['tom_low'],
  clave: ['rimshot'],
  cowbell: ['rimshot'],
};

/** Voices that may stand in for `voice`, nearest first; `_alt` voices use their base's list. */
export function closeVoices(voice: string): string[] {
  return CLOSE[voice.endsWith('_alt') ? voice.slice(0, -4) : voice] ?? [];
}
