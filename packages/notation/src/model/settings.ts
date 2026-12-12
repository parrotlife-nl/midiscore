import type { ChordStyle, GridName, KeySig, Meter } from '@miditools/core';
import type { DrumMapEntry, ClefName } from './score';

/** Per-channel voice settings (channel panel, proposal §5.2). */
export interface ChannelSettings {
  channel: number;
  name: string;
  abbr: string;
  drum: boolean;
  visible: boolean;
  order: number;
  drumMap: DrumMapEntry[];
  clef?: ClefName;
  /** Two braced staves, treble and bass, split at middle C (proposal §6.9); ignored for drums. */
  grandStaff: boolean;
  /** Split independent lines on each staff into two voices (upper and lower); ignored for drums. */
  twoVoices: boolean;
  useForChords: boolean;
  dynamics: boolean;
  articulations: boolean;
  /** Device profile id of the instrument this channel plays on (Score proposal §5.2); absent means General MIDI. */
  device?: string;
}

export interface BarRangeOverride {
  from: number; // 0-based bar index, inclusive
  to: number; // inclusive
  meter?: Meter;
  grid?: GridName;
}

export interface TranscriptionSettings {
  meter: Meter;
  /** User key override; undefined = detect. */
  key?: KeySig;
  grid: GridName;
  swing: 'auto' | 'off';
  /** BPM for live recordings without clock. */
  bpm: number;
  fillRatio: number; // 0.4
  staccatoRatio: number; // 0.75
  staccatoMaxShare: number; // 0.8
  accentMin: number; // 100
  accentOverMedian: number; // 12
  ghostBelow: number; // 45
  dynamicsLevels: number[]; // [32,52,72,90,108]
  chordSymbols: boolean;
  chordStyle: ChordStyle;
  title: string;
  composer: string;
  pageSize: 'A4' | 'Letter';
  overrides: BarRangeOverride[];
}

export const defaultSettings = (): TranscriptionSettings => ({
  meter: { count: 4, unit: 4 },
  grid: 'auto',
  swing: 'auto',
  bpm: 120,
  fillRatio: 0.4,
  staccatoRatio: 0.75,
  staccatoMaxShare: 0.8,
  accentMin: 100,
  accentOverMedian: 12,
  ghostBelow: 45,
  dynamicsLevels: [32, 52, 72, 90, 108],
  chordSymbols: true,
  chordStyle: 'standard',
  title: 'Untitled',
  composer: '',
  pageSize: 'A4',
  overrides: [],
});

/** Default drum map, General MIDI (proposal §6.7). */
export const defaultDrumMap = (): DrumMapEntry[] => [
  { notes: [35, 36], name: 'Kick', position: 1, head: 'normal' },
  { notes: [41, 43, 45], name: 'Low tom', position: 3, head: 'normal' },
  { notes: [39], name: 'Clap', position: 4, head: 'x' },
  { notes: [38, 40], name: 'Snare', position: 5, head: 'normal' },
  { notes: [37], name: 'Side stick', position: 5, head: 'x' },
  { notes: [47, 48], name: 'Mid tom', position: 6, head: 'normal' },
  { notes: [50], name: 'High tom', position: 7, head: 'normal' },
  { notes: [51, 59], name: 'Ride', position: 8, head: 'x' },
  { notes: [42, 44], name: 'Hi-hat', position: 9, head: 'x' },
  { notes: [46], name: 'Open hi-hat', position: 9, head: 'x', open: true },
  { notes: [49, 57], name: 'Crash', position: 10, head: 'x' },
];

export const FALLBACK_DRUM: DrumMapEntry = { notes: [], name: 'Other', position: 4, head: 'normal' };

export function defaultChannel(channel: number, name?: string): ChannelSettings {
  const drum = channel === 9;
  return {
    channel,
    name: name || (drum ? 'Drums' : `Voice ${channel + 1}`),
    abbr: abbreviate(name || (drum ? 'Drums' : `Voice ${channel + 1}`)),
    drum,
    visible: true,
    order: channel,
    drumMap: defaultDrumMap(),
    grandStaff: false,
    twoVoices: false,
    useForChords: true,
    dynamics: true,
    articulations: true,
  };
}

export function abbreviate(name: string): string {
  const n = name.trim();
  if (n.length <= 4) return n;
  // Keep a trailing number so 'Voice 1' and 'Voice 2' stay distinct: 'Voi. 1'.
  const m = /^(.*?)\s*(\d+)$/.exec(n);
  if (m && m[1]) return abbreviate(m[1]) + ' ' + m[2];
  return n.slice(0, 3) + '.';
}
