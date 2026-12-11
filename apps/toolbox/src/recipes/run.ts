/**
 * Running a recipe on one file or a batch (proposal §6 Batch, §8). Pure, so the batch worker, the page and tests
 * give the same result; naming is applied across the whole batch so no two outputs share a name.
 */
import { channelsOf, pairNotes, trackName } from '../notes';
import { getOp, runStep } from '../ops';
import { readMidi } from '../smf/read';
import { writeMidi } from '../smf/write';
import type { NamedFile, OpContext, Recipe } from '../types';
import { DEFAULT_NAMING, outputName, variables } from './recipe';

export interface StepReport {
  op: string;
  summary: string;
  changed: number;
  warnings: string[];
  /** Why the step did nothing: switched off, or its condition did not hold. */
  skipped?: string;
}

export interface RecipeRun {
  /** Named by the recipe's pattern; empty when a step failed. */
  outputs: NamedFile[];
  steps: StepReport[];
  error?: string;
}

/** Channel (1–16) and track name of an output, for `{channel}` and `{track}`. */
function describe(f: NamedFile): { channel?: number; track?: string } {
  const chans = [...new Set(f.file.tracks.flatMap(channelsOf))];
  const playing = f.file.tracks.filter((t) => t.events.some((e) => e.ev.type === 'noteOn'));
  return { channel: chans.length === 1 ? chans[0] + 1 : undefined, track: playing.length === 1 ? trackName(playing[0]) || undefined : undefined };
}

function nameOutputs(input: string, outs: NamedFile[], recipe: Recipe, taken: Set<string>): NamedFile[] {
  const pattern = recipe.naming?.trim() || DEFAULT_NAMING;
  return outs.map((f, i) =>
    ({ ...f, name: outputName(pattern, { name: input, recipe: recipe.name, output: f.name, index: outs.length > 1 ? i + 1 : undefined, ...describe(f) }, taken) }),
  );
}

/**
 * Runs every step on one file. `taken` holds the lower-case output names already used (a batch shares one), so a
 * file run alone and the same file in a batch get the same outputs unless their names collide.
 */
export function runRecipe(input: NamedFile, recipe: Recipe, taken = new Set<string>(), ctx?: OpContext): RecipeRun {
  const asked = variables(recipe);
  if (asked.length) return { outputs: [], steps: [], error: `Give a value for ${asked.map((v) => v.label).join(', ')} first.` };
  let files = [input];
  const steps: StepReport[] = [];
  for (const [i, step] of recipe.steps.entries()) {
    try {
      const r = runStep(files, step, ctx);
      const skipped = step.off ? 'switched off' : r.changed === 0 && /^Skipped: /.test(r.summary) ? r.summary.slice(9) : undefined;
      steps.push({ op: step.op, summary: r.summary, changed: r.changed, warnings: r.warnings, ...(skipped ? { skipped } : {}) });
      files = r.outputs;
    } catch (e) {
      return { outputs: [], steps, error: `Step ${i + 1} (${getOp(step.op)?.name ?? step.op}): ${(e as Error).message}` };
    }
  }
  return { outputs: nameOutputs(input.name, files, recipe, taken), steps };
}

export interface BatchInput {
  /** File name, with or without `.mid`. */
  name: string;
  bytes: Uint8Array;
}

export interface BatchOutput {
  /** File name with `.mid`. */
  name: string;
  /** Missing in a dry run. */
  bytes?: Uint8Array;
  notes: number;
}

export interface FileReport {
  name: string;
  ok: boolean;
  notesBefore: number;
  outputs: BatchOutput[];
  warnings: string[];
  steps: StepReport[];
  error?: string;
}

export interface BatchOptions {
  /** Dry run: everything but writing the output bytes. */
  dry?: boolean;
  onProgress?: (done: number, total: number, name: string) => void;
  /** Device profiles the recipe names, loaded beforehand. */
  ctx?: OpContext;
}

const baseName = (n: string) => n.replace(/\.midi?$/i, '');

/** Runs a recipe on each file; a file that fails is reported and the batch goes on. */
export function runBatch(files: BatchInput[], recipe: Recipe, opts: BatchOptions = {}): FileReport[] {
  const taken = new Set<string>();
  const reports: FileReport[] = [];
  files.forEach((f, i) => {
    opts.onProgress?.(i, files.length, f.name);
    const name = baseName(f.name);
    let input: NamedFile;
    const warnings: string[] = [];
    try {
      const { file, skipped } = readMidi(f.bytes);
      input = { name, file };
      if (skipped.length) warnings.push(`Opened as far as possible: ${skipped.length} part(s) skipped.`);
    } catch (e) {
      reports.push({ name: f.name, ok: false, notesBefore: 0, outputs: [], warnings, steps: [], error: `Could not open: ${(e as Error).message}` });
      return;
    }
    const r = runRecipe(input, recipe, taken, opts.ctx);
    reports.push({
      name: f.name,
      ok: !r.error,
      notesBefore: pairNotes(input.file).length,
      outputs: r.outputs.map((o) => ({ name: `${o.name}.mid`, notes: pairNotes(o.file).length, ...(opts.dry ? {} : { bytes: writeMidi(o.file) }) })),
      warnings: [...warnings, ...r.steps.flatMap((s) => s.warnings), ...(r.outputs.length || r.error ? [] : ['The result is empty: no file to write.'])],
      steps: r.steps,
      ...(r.error ? { error: r.error } : {}),
    });
  });
  opts.onProgress?.(files.length, files.length, '');
  return reports;
}

export const dryRun = (files: BatchInput[], recipe: Recipe, onProgress?: BatchOptions['onProgress'], ctx?: OpContext) => runBatch(files, recipe, { dry: true, onProgress, ctx });
