/**
 * Built-in starter recipes (proposal §8), CC0-1.0 data: copy and share freely. A device of `?` is asked when the
 * recipe runs.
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
  {
    ...base,
    name: 'One file per drum sound',
    description: 'One file per drum sound, for samplers, named after the sound on the device asked when it runs (or General MIDI).',
    naming: '{output}',
    steps: [{ op: 'splitPerDrumVoice', device: '?' }],
  },
  {
    ...base,
    name: 'General MIDI drums → device',
    description: 'Map General MIDI drum parts to the drum sounds of the device asked when it runs; sounds it lacks are listed.',
    naming: '{name}-{recipe}',
    steps: [{ op: 'mapToDevice', device: '?', from: 'gm' }],
  },
  {
    ...base,
    name: 'Make it fit device',
    description: 'Fix stuck notes, then fit the file to the device asked when it runs: drum sounds, channels, note range, one note at a time for a mono synth.',
    naming: '{name}-{recipe}',
    steps: [{ op: 'fixStuckNotes' }, { op: 'fitToDevice', device: '?', only: 'all' }],
  },
];
