/**
 * Timing's own file (Core spec §5.2, Timing §10): a run or a comparison as `.mtrun`, JSON with the Miditools envelope
 * and the full runs including raw timestamps. Import refuses other files and versions with a clear message, and
 * re-analyses the raw data so imported results follow the current statistics. Also the samples as CSV.
 */
import { analyse } from './analysis/index';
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
  return r as Run;
}

/** Results follow the current statistics: every run with raw data is analysed again. The self-test keeps its result. */
export function reanalyse(run: Run): Run {
  if (!run.raw) return run;
  const again = analyse(run.test, run.raw, { settings: run.settings, floor: run.floor, stoppedEarly: run.stoppedEarly, deviceName: run.ports.input?.name });
  return again ? { ...run, result: again.result, judgement: again.judgement } : run;
}

/** Parses an .mtrun file; the runs come back re-analysed. Throws MtrunError with a message for the user. */
export function parseMtrun(text: string): { kind: MtrunKind; runs: Run[] } {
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
  return { kind, runs: runs.map(reanalyse) };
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
