/**
 * A file's history (proposal §8): the original plus a list of steps with an undo cursor. The result is always
 * recomputed from the original, so switching a step off or removing one replays everything after it.
 */
import { runAnyStep } from './edit';
import type { NamedFile, OpContext, OpResult, Step } from './types';

export interface HistoryResult {
  outputs: NamedFile[];
  /** One result per active step, switched-off steps included; shorter than `steps` when a step failed. */
  perStep: OpResult[];
  /** Why a step failed, e.g. "Step 2 (quantize): …"; the outputs are then those before that step. */
  error?: string;
}

export class History {
  readonly original: NamedFile;
  private all: Step[] = [];
  private cursor = 0;
  /** cache[i]: the outputs after the first i+1 steps, valid while the key (those steps as JSON) matches. */
  private cache: { key: string; outputs: NamedFile[]; result: OpResult }[] = [];

  /** Device profiles for steps that name one; a step that failed for want of one is not cached, so it reruns. */
  constructor(original: NamedFile, readonly ctx?: OpContext) {
    this.original = original;
  }

  /** The active steps, up to the undo cursor. */
  get steps(): Step[] {
    return this.all.slice(0, this.cursor);
  }
  get canUndo(): boolean {
    return this.cursor > 0;
  }
  get canRedo(): boolean {
    return this.cursor < this.all.length;
  }

  /** Adds a step after the cursor; steps that were undone are dropped. */
  push(step: Step): void {
    this.all = [...this.steps, structuredClone(step)];
    this.cursor = this.all.length;
  }
  undo(): void {
    if (this.canUndo) this.cursor--;
  }
  redo(): void {
    if (this.canRedo) this.cursor++;
  }
  /** Switches an active step off, or back on. */
  toggle(index: number): void {
    const s = this.active(index);
    if (s.off) delete s.off;
    else s.off = true;
  }
  /** The last active step, if any. */
  get last(): Step | undefined {
    return this.all[this.cursor - 1];
  }
  /** Replaces an active step, e.g. after its options were changed. */
  update(index: number, step: Step): void {
    this.active(index);
    this.all[index] = structuredClone(step);
  }
  /** Removes an active step for good (it cannot be redone). */
  remove(index: number): void {
    this.active(index);
    this.all = this.steps.filter((_, i) => i !== index);
    this.cursor = this.all.length;
  }

  private active(index: number): Step {
    if (index < 0 || index >= this.cursor) throw new RangeError(`No step ${index + 1} in the history.`);
    return this.all[index];
  }

  result(): HistoryResult {
    let files: NamedFile[] = [this.original];
    const perStep: OpResult[] = [];
    let key = '';
    const steps = this.steps;
    for (let i = 0; i < steps.length; i++) {
      key += `${JSON.stringify(steps[i])}\n`;
      const hit = this.cache[i];
      if (hit && hit.key === key) {
        files = hit.outputs;
        perStep.push(hit.result);
        continue;
      }
      this.cache.length = i;
      try {
        const r = runAnyStep(files, steps[i], this.ctx);
        this.cache[i] = { key, outputs: r.outputs, result: r };
        files = r.outputs;
        perStep.push(r);
      } catch (e) {
        return { outputs: files, perStep, error: `Step ${i + 1} (${steps[i].op}): ${e instanceof Error ? e.message : String(e)}` };
      }
    }
    return { outputs: files, perStep };
  }
}
