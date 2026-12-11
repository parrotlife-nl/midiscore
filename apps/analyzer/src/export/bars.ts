/**
 * The analysis bar by bar (proposal §12) as JSON (the Core spec §5.2 envelope) and as CSV for a spreadsheet: one row
 * per bar, then a group of columns per voice.
 */
import { AnalysisEngine, type BarFigures, type EngineInput, type EngineOptions } from '../engine';

export const BARS_SCHEMA_VERSION = 1;
/**
 * The key of a bar is read over the 4 bars ending there: long enough to settle on a key, short enough to follow a
 * modulation, whatever window the dashboard shows.
 */
export const BAR_KEY_WINDOW = '4' as const;

export interface BarsExport {
  app: 'miditools';
  kind: 'analyzer-bars';
  schemaVersion: number;
  created: string;
  name: string;
  /** Bars over which each bar's key is read. */
  keyWindowBars: number;
  bars: BarRow[];
}

export interface BarRow {
  bar: number;
  /** Seconds from the exported MIDI file's tick 0 (the first bar line). */
  startS: number;
  bpm: number | null;
  meter: string;
  key: { name: string; tonic: string; mode: string; confidence: number } | null;
  chords: { beat: number; symbol: string; numeral: string | null }[];
  voices: { voice: string; name: string; notes: number; velocityMean: number; offsetMs: number | null; spreadMs: number | null; swingPct: number | null }[];
}

/** The session through a fresh engine, bar by bar. Empty when the session has no beat grid. */
export function barFigures(events: EngineInput[], options: Partial<EngineOptions>): BarFigures[] {
  if (!events.length) return [];
  const engine = new AnalysisEngine({ ...options, window: BAR_KEY_WINDOW });
  engine.push(events);
  return engine.bars(events[events.length - 1].t);
}

// `+ 0`: a rounded −0 becomes 0, as it reads back from the JSON.
const round = (v: number | null, digits: number) => (v === null || !Number.isFinite(v) ? null : Number(v.toFixed(digits)) + 0);

/** `startMs`: the time of the MIDI export's tick 0, so bar times match the file. */
export function barsExport(bars: BarFigures[], startMs: number, name: string, created = new Date()): BarsExport {
  return {
    app: 'miditools',
    kind: 'analyzer-bars',
    schemaVersion: BARS_SCHEMA_VERSION,
    created: created.toISOString(),
    name,
    keyWindowBars: Number(BAR_KEY_WINDOW),
    bars: bars.map((b) => ({
      bar: b.bar,
      startS: round((b.startMs - startMs) / 1000, 3)!,
      bpm: round(b.bpm, 2),
      meter: `${b.meter.count}/${b.meter.unit}`,
      key: b.key ? { name: b.key.name, tonic: b.key.tonic, mode: b.key.mode, confidence: round(b.key.confidence, 2)! } : null,
      chords: b.chords,
      voices: b.voices.map((v) => ({
        voice: v.voice,
        name: v.name,
        notes: v.notes,
        velocityMean: round(v.velocityMean, 1)!,
        offsetMs: round(v.offsetMs, 2),
        spreadMs: round(v.spreadMs, 2),
        swingPct: round(v.swingPct, 1),
      })),
    })),
  };
}

export const barsJson = (x: BarsExport) => `${JSON.stringify(x, null, 2)}\n`;

/** RFC 4180 field: quoted when it holds a comma, quote or line break. */
const field = (v: string | number | null) => {
  const s = v === null ? '' : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Per-voice columns: what each figure means, in a musician's words, with its unit. */
const VOICE_COLUMNS: [string, (v: BarRow['voices'][number]) => number | null][] = [
  ['notes', (v) => v.notes],
  ['average velocity (1–127)', (v) => v.velocityMean],
  ['ahead (−) or behind (+) the beat (ms)', (v) => v.offsetMs],
  ['timing spread (ms)', (v) => v.spreadMs],
  ['swing (% of the pair; 50 = straight)', (v) => v.swingPct],
];

export function barsCsv(x: BarsExport): string {
  const voices: { voice: string; name: string }[] = [];
  for (const b of x.bars) for (const v of b.voices) if (!voices.some((w) => w.voice === v.voice)) voices.push({ voice: v.voice, name: v.name });
  const head = [
    'Bar',
    'Starts at (seconds from the first bar line)',
    'Tempo (BPM)',
    'Meter',
    `Key (over ${x.keyWindowBars} bars)`,
    'Key certainty (%)',
    'Chords (beat: chord)',
    ...voices.flatMap((v) => VOICE_COLUMNS.map(([label]) => `${v.name}: ${label}`)),
  ];
  const rows = x.bars.map((b) => [
    b.bar,
    b.startS,
    b.bpm,
    b.meter,
    b.key?.name ?? null,
    b.key ? Math.round(b.key.confidence * 100) : null,
    b.chords.map((c) => `${c.beat}: ${c.symbol}`).join('  '),
    ...voices.flatMap((v) => {
      const got = b.voices.find((w) => w.voice === v.voice);
      return VOICE_COLUMNS.map(([, pick]) => (got ? pick(got) : null));
    }),
  ]);
  // A byte-order mark, so a spreadsheet reads the ♯, ♭ and dashes as UTF-8.
  return `﻿${[head, ...rows].map((r) => r.map(field).join(',')).join('\r\n')}\r\n`;
}
