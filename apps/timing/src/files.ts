/**
 * Timing's own file (Core spec §5.2, Timing §10): a run or a comparison as `.mtrun`, JSON with the Miditools envelope
 * and the full runs including raw timestamps. Import refuses other files and versions with a clear message, and
 * re-analyses the raw data so imported results follow the current statistics. Also the samples as CSV.
 */
import { inlineAnalyser, type Analysed, type Analyser } from './analysis/analyser';
import type { Run, TestId } from './types';
import { TESTS } from './ui/format';

export const MTRUN_VERSION = 1;
export const MTRUN_EXT = '.mtrun';
export type MtrunKind = 'timing-run' | 'timing-comparison';

interface Envelope {
  app: 'miditools';
  kind: MtrunKind;
  schemaVersion: number;
  created: string;
}
export interface RunFile extends Envelope {
  kind: 'timing-run';
  run: Run;
}
export interface ComparisonFile extends Envelope {
  kind: 'timing-comparison';
  runs: Run[];
}

export function runFile(run: Run, created = new Date()): RunFile {
  return { app: 'miditools', kind: 'timing-run', schemaVersion: MTRUN_VERSION, created: created.toISOString(), run };
}

export function comparisonFile(runs: Run[], created = new Date()): ComparisonFile {
  return { app: 'miditools', kind: 'timing-comparison', schemaVersion: MTRUN_VERSION, created: created.toISOString(), runs };
}

export class MtrunError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MtrunError';
  }
}

const TEST_IDS = new Set<TestId>(TESTS.map((t) => t.id));

function checkRun(x: unknown): Run {
  const r = x as Partial<Run> | null;
  if (!r || typeof r !== 'object' || typeof r.id !== 'string' || !TEST_IDS.has(r.test as TestId) || !r.result || !r.floor || typeof r.date !== 'string') {
    throw new MtrunError('This .mtrun file is damaged: a run in it is incomplete.');
  }
  if (r.raw !== null && r.raw !== undefined && !rawIsWellFormed(r.raw)) throw new MtrunError(DAMAGED_RAW);
  if (!r.settings || typeof r.settings !== 'object' || !r.ports || typeof r.ports !== 'object') {
    throw new MtrunError('This .mtrun file is damaged: a run in it is incomplete.');
  }
  return r as Run;
}

const DAMAGED_RAW = 'This .mtrun file is damaged: the measured timestamps of a run cannot be read.';

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const numbers = (v: unknown) => Array.isArray(v) && v.every(isNum);

/** The raw samples are re-analysed on import, so their shape is checked first: a damaged file gets a message, not a crash. */
function rawIsWellFormed(raw: unknown): boolean {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r !== 'object') return false;
  switch (r.kind) {
    case 'clock':
      return numbers(r.pulses) && Array.isArray(r.transport) && r.transport.every((x) => x && typeof x === 'object' && isNum((x as { t: unknown }).t));
    case 'pings':
      return (
        Array.isArray(r.pings) &&
        r.pings.every((p) => {
          const q = p as Record<string, unknown> | null;
          return !!q && isNum(q.sent) && isNum(q.note) && isNum(q.velocity) && (q.returned === null || isNum(q.returned));
        }) &&
        isNum(r.loadPerSecond) &&
        isNum(r.unmatched)
      );
    case 'follow':
      return numbers(r.clockSent) && isNum(r.startSent) && numbers(r.notes) && (r.noteEvery === '16th' || r.noteEvery === 'beat');
    case 'drift':
      return numbers(r.a) && numbers(r.b) && (r.mode === 'timing' || r.mode === 'device-a' || r.mode === 'free-run');
    default:
      return false;
  }
}

/** Results follow the current statistics: every run with raw data is analysed again. The self-test keeps its result. */
export async function reanalyse(run: Run, analyser: Analyser = inlineAnalyser): Promise<Run> {
  if (!run.raw) return run;
  let again: Analysed | null;
  try {
    again = await analyser(run.test, run.raw, { settings: run.settings, floor: run.floor, stoppedEarly: run.stoppedEarly, deviceName: run.ports.input?.name });
  } catch (err) {
    // Well-formed but impossible data is a damaged file to the user; the console keeps the cause, which may be a bug in the analysis.
    console.error('Timing: re-analysing an imported run failed', err);
    throw new MtrunError(DAMAGED_RAW);
  }
  return again ? { ...run, result: again.result, judgement: again.judgement } : run;
}

/** Parses an .mtrun file; the runs come back re-analysed. Rejects with MtrunError, with a message for the user. */
export async function parseMtrun(text: string, analyser: Analyser = inlineAnalyser): Promise<{ kind: MtrunKind; runs: Run[] }> {
  type Loose = { app?: unknown; kind?: unknown; schemaVersion?: unknown; run?: unknown; runs?: unknown };
  let doc: Loose | null;
  try {
    doc = JSON.parse(text) as Loose | null;
  } catch {
    throw new MtrunError('This file is not an .mtrun file (it is not JSON).');
  }
  if (!doc || typeof doc !== 'object' || doc.app !== 'miditools') throw new MtrunError('This file is not a Miditools file.');
  if (doc.kind !== 'timing-run' && doc.kind !== 'timing-comparison') {
    throw new MtrunError(`This is a Miditools “${String(doc.kind)}” file, not a Timing run or comparison.`);
  }
  if (doc.schemaVersion !== MTRUN_VERSION) {
    throw new MtrunError(`This .mtrun file uses format version ${String(doc.schemaVersion)}; this version of Timing reads version ${MTRUN_VERSION} only.`);
  }
  const kind: MtrunKind = doc.kind;
  const runs = kind === 'timing-run' ? [checkRun(doc.run)] : Array.isArray(doc.runs) ? doc.runs.map(checkRun) : [];
  if (runs.length === 0) throw new MtrunError('This .mtrun file holds no runs.');
  return { kind, runs: await Promise.all(runs.map((r) => reanalyse(r, analyser))) };
}

// ---------------------------------------------------------------- CSV

const n3 = (v: number) => (Number.isFinite(v) ? v.toFixed(3) : '');
const cell = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

/** The samples of a run, one row per sample, times in ms since the first sample. Null when the run has none. */
export function sampleTable(run: Run): { header: string[]; rows: string[][] } | null {
  const raw = run.raw;
  const r = run.result;
  if (raw?.kind === 'clock') {
    const t0 = raw.pulses[0] ?? 0;
    return {
      header: ['pulse', 'time_ms', 'interval_ms'],
      rows: raw.pulses.map((t, i) => [String(i + 1), n3(t - t0), i ? n3(t - raw.pulses[i - 1]!) : '']),
    };
  }
  if (raw?.kind === 'pings') {
    const t0 = raw.pings[0]?.sent ?? 0;
    return {
      header: ['ping', 'sent_ms', 'returned_ms', 'round_trip_ms', 'note', 'velocity'],
      rows: raw.pings.map((p, i) => [
        String(i + 1),
        n3(p.sent - t0),
        p.returned === null ? '' : n3(p.returned - t0),
        p.returned === null ? '' : n3(p.returned - p.sent),
        String(p.note),
        String(p.velocity),
      ]),
    };
  }
  if (r.test === 'clock-follow') return { header: ['note', 'time_ms', 'offset_ms'], rows: r.offsets.map(([t, o], i) => [String(i + 1), n3(t), n3(o)]) };
  if (r.test === 'drift') return { header: ['beat', 'time_ms', 'offset_b_vs_a_ms'], rows: r.offsets.map(([t, o], i) => [String(i + 1), n3(t), n3(o)]) };
  if (r.test === 'self-test' && r.ownClock?.residuals.length) {
    return { header: ['pulse', 'time_ms', 'phase_offset_ms'], rows: r.ownClock.residuals.map(([t, o], i) => [String(i + 1), n3(t), n3(o)]) };
  }
  return null;
}

/** What each CSV column holds, so the export can say it where users see it. */
const COLUMN_MEANING: Readonly<Record<string, string>> = {
  run: 'run letter and setup label',
  setup: 'setup name',
  pulse: 'clock pulse number',
  time_ms: 'time since the first pulse',
  interval_ms: 'gap since the previous pulse',
  ping: 'ping number',
  sent_ms: 'when the ping was sent, since the first ping',
  returned_ms: 'when it came back, since the first ping (empty: lost)',
  round_trip_ms: 'out and back (empty: lost)',
  note: 'note number',
  velocity: 'velocity of the ping (with the note, it tells pings apart)',
  offset_ms: 'late (+) or early (−) against the expected 16th or beat',
  offset_b_vs_a_ms: 'device B behind (+) or ahead (−) of device A',
  phase_offset_ms: 'pulse against a perfectly steady clock',
  beat: 'beat number',
};

/** One line per CSV column for the export menu: "name: meaning". Null when the runs have no samples. */
export function csvColumns(runs: readonly { label: string; run: Run }[]): string[] | null {
  const table = runs.map((x) => sampleTable(x.run)).find((t) => t);
  if (!table) return null;
  const header = runs.length > 1 ? ['run', 'setup', ...table.header] : table.header;
  // Follow and drift count time from Start (their offsets are kept that way); clock rows from the first pulse.
  const fromStart = table.header.includes('offset_ms') || table.header.includes('offset_b_vs_a_ms');
  return header.map((c) => `${c}: ${c === 'time_ms' && fromStart ? 'time since the run started' : (COLUMN_MEANING[c] ?? c)}`);
}

/** CSV of one run, or of several with a run and setup column in front. Null when there are no samples. */
export function samplesCsv(runs: readonly { label: string; run: Run }[]): string | null {
  const tables = runs.map((x) => ({ ...x, table: sampleTable(x.run) })).filter((x) => x.table);
  if (tables.length === 0) return null;
  const lines: string[] = [];
  if (runs.length === 1) {
    const t = tables[0]!.table!;
    lines.push(t.header.join(','), ...t.rows.map((r) => r.join(',')));
  } else {
    lines.push(['run', 'setup', ...tables[0]!.table!.header].join(','));
    for (const x of tables) for (const row of x.table!.rows) lines.push([cell(x.label), cell(x.run.setupName), ...row].join(','));
  }
  return lines.join('\n') + '\n';
}
