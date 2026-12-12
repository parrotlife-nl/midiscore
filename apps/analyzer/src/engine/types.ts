/**
 * The contract between the analysis engine (runs in a Web Worker, and directly in unit tests) and the UI.
 * Everything here is plain data so it crosses postMessage unchanged.
 */
import type { VerdictResult } from '@miditools/core';

/** One incoming MIDI message. `t` is ms on the performance.now() timeline (Core spec §4.2). */
export interface EngineInput {
  /** Port id; a voice is port + channel (Core spec §4.1). */
  port: string;
  t: number;
  bytes: number[];
}

/** `port:channel` with channel 1–16, e.g. `demo:10`. */
export type VoiceId = string;

export type WindowSize = '4' | '16' | 'all';

/** MusicXML mode names (fixture convention, `tests/fixtures/README.md`). */
export type ModeName = 'major' | 'minor' | 'dorian' | 'phrygian' | 'lydian' | 'mixolydian' | 'aeolian' | 'locrian' | 'harmonic_minor';

export interface EngineOptions {
  window: WindowSize;
  /** Port whose MIDI clock drives timing; null = the first port that sends clock. Clock from others is ignored. */
  clockPort: string | null;
  /** Precision floor from core's self-test, for can't-tell verdicts (Core spec §4.3). */
  precisionFloorMs: number;
  /** Voices left out of key and chord detection ("use for harmony" off). Drums (channel 10) are always left out. */
  harmonyOff: VoiceId[];
  /**
   * Tempo set on the device sending clock. Tempo accuracy is judged only against it: rounding the measured tempo
   * would call a steady 120.3 BPM clock loose. null = unknown, so clock stability rests on jitter alone.
   */
  nominalBpm: number | null;
}

export const DEFAULT_OPTIONS: EngineOptions = { window: '16', clockPort: null, precisionFloorMs: 0.1, harmonyOff: [], nominalBpm: null };

/**
 * Meter detected from the notes (clock gives the tempo only). The counted beat is the lower number: 7/8 and 6/8
 * count eighths, 3/4 quarters. `grouping` gives the beat groups of an x/8 bar in eighths ([2, 2, 3]), null for x/4.
 */
export interface Meter {
  count: number;
  unit: number;
  grouping: number[] | null;
  confidence: number;
}

/**
 * Beat grid on the ms timeline: counted beat n (0-based from bar 1 beat 1) falls at origin + n × beatMs. Beats are
 * the meter's unit (eighths in 6/8 and 7/8), so beatsPerBar is the meter's count.
 */
export interface Grid {
  originMs: number;
  beatMs: number;
  beatsPerBar: number;
  source: 'clock' | 'estimate';
}

export interface TempoResult {
  bpm: number | null;
  source: 'clock' | 'estimate' | 'none';
  confidence: number;
  /** Tempo over time for the stability sparkline, oldest first, one point per beat at most. */
  history: { t: number; bpm: number }[];
}

export interface ClockResult {
  /** Port the clock is taken from; null when no clock arrives. */
  port: string | null;
  /** Ports that send clock (the user picks one when there are several). */
  ports: string[];
  running: boolean;
  pulses: number;
  /** Clock jitter, live row `clock-jitter-live` (Core spec §4.4): P99 of absolute phase residuals after a line fit. */
  jitterMs: number | null;
  jitter: VerdictResult | null;
  /** Tempo accuracy, live row, in ppm against `nominalBpm`; null while that is unknown. */
  tempoPpm: number | null;
  tempoAccuracy: VerdictResult | null;
  /** The worse of the two (clock stability). */
  stability: VerdictResult | null;
  /** Interval spread, extra information only: P50/P99 of |interval − median| in ms. */
  intervalSpread: { p50: number; p99: number } | null;
  /** Clock jitter over time for the sparkline. */
  jitterHistory: { t: number; ms: number }[];
}

export interface KeyGuess {
  /** ASCII tonic spelling, e.g. `F#`, `Bb`. */
  tonic: string;
  tonicPc: number;
  mode: ModeName;
  /** The major/minor reading (for the "major-minor only" view). */
  majorMinor: 'major' | 'minor';
  /** Display name with ♯/♭, e.g. `D Dorian`. */
  name: string;
  confidence: number;
  /** Pitch classes of the scale, tonic first. */
  scale: number[];
}

export interface KeyResult {
  best: KeyGuess | null;
  runnerUp: KeyGuess | null;
}

export interface ChordEvent {
  bar: number; // 1-based
  beat: number; // 1-based
  t: number; // ms
  /** ASCII, shortest spelling: `Am7`, `Cmaj7`, `C/E`, `Bdim`, `Bm7b5`. The UI renders ♭/♯. */
  symbol: string;
  /** Roman numeral relative to the current key, ASCII (`i7`, `bVII`, `viio`, `vii7b5`); null without a key. */
  numeral: string | null;
  confidence: number;
}

export interface ChordResult {
  now: ChordEvent | null;
  /** Chord changes over the window, oldest first (the last 4 feed Chord now). */
  recent: ChordEvent[];
}

export interface NotesResult {
  /** Pitch classes weighted by duration (seconds), all non-drum voices. */
  histogram: number[];
  perVoice: Record<VoiceId, number[]>;
  /** Share of notes outside the detected scale, 0–1. */
  outsideByCount: number;
  outsideByDuration: number;
  /** Outside pitch classes with their counts, most frequent first. */
  outside: { pc: number; count: number }[];
  total: number;
}

export interface VoiceTiming {
  voice: VoiceId;
  name: string;
  notes: number;
  /** Mean offset from the (swung) grid in ms: negative = ahead (push), positive = behind (laid back). */
  offsetMs: number | null;
  /** Same as % of a 16th. */
  offsetPct16: number | null;
  /** Performance spread (Core spec §4.4): SD of offsets after removing the mean, ms. */
  spreadMs: number | null;
  spread: VerdictResult | null;
  /** Long note's share of a swung pair, % (50 = straight). */
  swingPct: number | null;
  swingGrid: '8th' | '16th' | null;
  flams: number;
  /** Mean spacing of the flams in ms. */
  flamMs: number | null;
  /** Drum note number, on the per-instrument rows of `TimingResult.drumNotes` only. */
  note?: number;
  /** Notes below velocity 40 and at or above 100 (fixture convention `ghost_velocity_lt` / `accent_velocity_gte`). */
  ghosts?: number;
  accents?: number;
}

export interface TimingResult {
  voices: VoiceTiming[];
  /** The same figures per drum instrument (kick, snare, hats …) of each drum voice, named as in the fixtures. */
  drumNotes?: VoiceTiming[];
}

export interface GrooveVoice {
  voice: VoiceId;
  /** Drum note number. */
  note: number;
  name: string;
  /** Per 16th step (16 per bar in 4/4, 12 in 3/4 and 6/8, 14 in 7/8): mean velocity, mean offset (ms), hit count. null = no hits on that step. */
  velocity: (number | null)[];
  offsetMs: (number | null)[];
  hits: number[];
}

export interface GrooveResult {
  /** 16ths per bar. */
  steps: number;
  /** Steps (0-based) where a beat or beat group starts: [0, 4, 8, 12] in 4/4, [0, 6] in 6/8, [0, 4, 8] in 7/8 2+2+3. */
  beats: number[];
  voices: GrooveVoice[];
}

export interface RepeatResult {
  loopBars: number | null;
  /** The same over the drum voices alone; null without drums. */
  drumLoopBars: number | null;
  /** Share of bars identical to the bar one loop earlier, 0–1. */
  identical: number | null;
  chordCycleBars: number | null;
  /** Bar-by-bar similarity 0–1 over the window, [i][j]. */
  similarity: number[][];
  /** First bar number of the similarity map. */
  firstBar: number;
}

export interface ChannelStats {
  voice: VoiceId;
  name: string;
  notesPerBar: number | null;
  low: number | null;
  high: number | null;
  polyphony: number;
  /** Share of the notes below MIDI 48 (an octave under middle C), 0–1; null without notes. */
  lowShare: number | null;
  /** Notes of this voice per bar of the window (bar 1-based), bars without notes left out. */
  notesByBar: { bar: number; notes: number }[];
  /**
   * Velocity histogram (8 bins of 16), mean and SD over the window; `perBar` is the mean velocity of each bar of the
   * window that has notes of this voice (bar 1-based), the last 64 at most, for the Velocity card's "over time" view.
   */
  velocity: { histogram: number[]; mean: number | null; sd: number | null; perBar: { bar: number; mean: number }[] };
}

export interface ActivityResult {
  /** Messages per second over the last second, per voice and type. */
  perVoice: Record<VoiceId, { notes: number; cc: number; other: number }>;
  clockPerSecond: number;
  totals: { notes: number; cc: number; clock: number; sysex: number; other: number };
}

export interface Snapshot {
  /** Time this snapshot describes (ms). */
  t: number;
  window: WindowSize;
  /** Bars covered by the window (1-based, inclusive); null before a grid exists. */
  windowBars: { from: number; to: number } | null;
  position: { bar: number; beat: number } | null;
  grid: Grid | null;
  /** Meter with confidence and hysteresis; null before a grid exists. */
  meter: Meter | null;
  playing: boolean;
  tempo: TempoResult;
  clock: ClockResult;
  key: KeyResult;
  chords: ChordResult;
  notes: NotesResult;
  timing: TimingResult;
  groove: GrooveResult;
  repeats: RepeatResult;
  channels: ChannelStats[];
  activity: ActivityResult;
  /** Voices seen so far with default names ("demo · ch 10"). */
  voices: { voice: VoiceId; port: string; channel: number; name: string; drums: boolean }[];
}

/** One voice in one bar, for the per-bar export. Timing figures are null where the bar has too few notes. */
export interface BarVoice {
  voice: VoiceId;
  name: string;
  notes: number;
  velocityMean: number;
  /** Push/pull from the (swung) grid, ms: negative = ahead. */
  offsetMs: number | null;
  spreadMs: number | null;
  /** Long note's share of a swung pair, % (50 = straight). */
  swingPct: number | null;
}

/** One bar of the session as the analysis read it (proposal §12, per-bar export). */
export interface BarFigures {
  /** 1-based. */
  bar: number;
  /** ms on the session's timeline. */
  startMs: number;
  /** Quarter notes per minute over the bar. */
  bpm: number | null;
  meter: { count: number; unit: number };
  key: KeyGuess | null;
  /** Chords sounding in the bar, in order, with the beat (1-based) each starts on or carries into. */
  chords: { beat: number; symbol: string; numeral: string | null }[];
  voices: BarVoice[];
}

/** Messages to the worker. */
export type ToWorker =
  | { type: 'input'; events: EngineInput[] }
  | { type: 'options'; options: Partial<EngineOptions> }
  | { type: 'reset' }
  | { type: 'analyze-file'; events: EngineInput[]; options?: Partial<EngineOptions> };

/** Messages from the worker. */
export type FromWorker = { type: 'snapshot'; snapshot: Snapshot } | { type: 'file-result'; snapshot: Snapshot };
