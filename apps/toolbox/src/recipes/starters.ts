/**
 * Built-in starter recipes (proposal §8), CC0-1.0 data: copy and share freely.
 * Only the starters the current operations can express. "One file per drum sound", "General MIDI drums → device"
 * and "Make it fit device" need device profiles and mapping operations, and join this list with them.
 */
import type { Recipe } from '../types';

const base = { app: 'miditools', kind: 'recipe', schemaVersion: 1, created: '2026-12-11T00:00:00Z' } as const;

export const STARTERS: Recipe[] = [
  {
    ...base,
    name: 'Clean up a DAW export',
    description: 'Fix stuck notes, overlaps and duplicates, drop empty tracks and put the tempo map in the first track.',
    naming: '{name}-clean',
    steps: [{ op: 'fixStuckNotes' }, { op: 'fixOverlaps' }, { op: 'removeDuplicates' }, { op: 'removeEmptyTracks' }, { op: 'moveTempoMap' }],
  },
  {
    ...base,
    name: 'Split per channel',
    description: 'One file per MIDI channel, each with the tempo and meter.',
    naming: '{name}-ch{channel}',
    steps: [{ op: 'splitPerChannel' }],
  },
  {
    ...base,
    name: 'Transpose by ?',
    description: 'Move every pitched note by a number of semitones asked when it runs. Drum tracks stay as they are.',
    naming: '{name}-transposed',
    steps: [{ op: 'transpose', semitones: '?', skipDrums: true }],
  },
];
