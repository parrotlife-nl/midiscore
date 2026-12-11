/** The engine's summary as Inspector rows in musician words, plus what the piano roll needs. */
import { summarize } from '../inspect/summary';
import type { MidiFileModel, TrackSummary } from '../types';

export interface SummaryView {
  rows: [label: string, value: string][];
  tracks: TrackSummary[];
  notes: number;
  warnings: string[];
  ppq: number;
  /** Length in quarters. */
  beats: number;
  beatsPerBar: number;
}

const bpm = (n: number) => String(Math.round(n * 10) / 10);

export function summaryOf(file: MidiFileModel, name: string): SummaryView {
  const s = summarize(file, name);
  const [num, den] = (s.meters[0]?.meter ?? '4/4').split('/').map(Number);
  const tempo = s.tempos.length === 0 ? `${bpm(s.tempo)} BPM (none set)` : s.tempos.length === 1 ? `${bpm(s.tempo)} BPM` : `${bpm(s.tempo)} BPM, ${s.tempos.length - 1} changes`;
  const rows: [string, string][] = [
    ['Type', `${s.format}${s.format === 0 ? ' (one track)' : s.format === 1 ? ' (tracks)' : ' (patterns)'}`],
    ['Resolution', `${s.ppq} PPQ`],
    ['Tracks', String(s.tracks.length)],
    ['Notes', String(s.notes)],
    ['Tempo', tempo],
    ['Meter', s.meters.length ? [...new Set(s.meters.map((m) => m.meter))].join(', ') : '4/4 (none set)'],
    ['Length', `${s.bars} bars · ${s.duration}`],
  ];
  if (s.key) rows.push(['Key', s.key]);
  return { rows, tracks: s.tracks, notes: s.notes, warnings: s.warnings, ppq: s.ppq, beats: s.lengthTicks / s.ppq, beatsPerBar: (num * 4) / den || 4 };
}
