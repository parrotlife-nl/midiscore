/** One line of the results table: what was measured, the value, and what it means for a musician. */
export interface Row {
  label: string;
  value: string;
  explain: string;
}

export interface CheckOutput {
  data: Record<string, unknown>;
  rows: Row[];
}

export interface Choice {
  label: string;
  value: number;
}

export interface RunCtx {
  /** True once the user pressed Stop; long checks finish early with what they have. */
  readonly stopped: boolean;
  /** The chosen option (a duration in ms or a count, per check). */
  readonly choice: number;
  /** Empty element inside the check, for anything it needs to show while running (e.g. a canvas). */
  readonly area: HTMLElement;
  /** Registered cleanups run on Stop and always when the check ends, so no timer outlives it. */
  onCleanup(fn: () => void): void;
  setTimeout(fn: () => void, ms: number): void;
  setInterval(fn: () => void, ms: number): void;
  /** Resolves after ms, or straight away when the user presses Stop. */
  sleep(ms: number): Promise<void>;
  status(text: string): void;
  /** fraction in [0, 1]; remainingMs shown next to the bar when given. */
  progress(fraction: number, remainingMs?: number): void;
}

export type Needs = 'nothing' | 'midi' | 'loopback' | 'sysex-loopback' | 'click';

export interface Check {
  id: string;
  num: string;
  title: string;
  /** One sentence: what this answers. */
  about: string;
  needs: Needs;
  /** Extra instruction shown while it runs, e.g. "switch to another tab". */
  hint?: string;
  choices?: Choice[];
  auto?: boolean;
  /** Return false (with a reason) when the browser can't run it at all. */
  available?: () => true | string;
  run(ctx: RunCtx): Promise<CheckOutput>;
}

export const fmtMs = (v: number | null | undefined, digits = 3): string =>
  v === null || v === undefined || !Number.isFinite(v) ? 'n/a' : `${Number(v.toFixed(digits))} ms`;
