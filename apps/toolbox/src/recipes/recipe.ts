/**
 * Recipes (proposal §8): the `.mtrecipe` file in the shared envelope (Core spec §5.2), variables asked at run
 * time, and output naming. Pure: no browser APIs, so the page, the batch worker and tests share it.
 */
import { checkOptions, getOp } from '../ops';
import { stepOptions, type Condition, type OptionSpec, type Recipe, type Scope, type Step } from '../types';

export const RECIPE_VERSION = 1;
/** Naming used when a recipe sets none: the name the operations gave (e.g. song-ch10), then the recipe. */
export const DEFAULT_NAMING = '{output}-{recipe}';
/** An option value asked when the recipe runs. */
export const ASK = '?';

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const intList = (v: unknown, min: number, max: number) => Array.isArray(v) && v.every((x) => Number.isInteger(x) && x >= min && x <= max);

function checkScope(s: unknown): asserts s is Scope {
  if (!isObj(s)) throw new Error('its selection must be an object.');
  if (s.tracks !== undefined && !intList(s.tracks, 0, 65535)) throw new Error('its selected tracks must be track numbers.');
  if (s.channels !== undefined && !intList(s.channels, 0, 15)) throw new Error('its selected channels must be 0–15.');
  if (s.range !== undefined && !(Array.isArray(s.range) && s.range.length === 2 && intList(s.range, 0, Number.MAX_SAFE_INTEGER))) throw new Error('its range must be two ticks.');
}

function checkCondition(c: unknown): asserts c is Condition {
  if (!isObj(c)) throw new Error('its condition must be an object.');
  for (const k of Object.keys(c)) if (!['drumTracks', 'channel', 'longerThanBars'].includes(k)) throw new Error(`its condition “${k}” is unknown.`);
  if (c.drumTracks !== undefined && typeof c.drumTracks !== 'boolean') throw new Error('“drum tracks only” must be on or off.');
  if (c.channel !== undefined && !(Number.isInteger(c.channel) && (c.channel as number) >= 1 && (c.channel as number) <= 16)) throw new Error('its condition channel must be 1–16.');
  if (c.longerThanBars !== undefined && !(typeof c.longerThanBars === 'number' && c.longerThanBars >= 0)) throw new Error('its condition “longer than” must be a number of bars.');
}

/** Checks one step; options left as `"?"` are fine here (they are asked at run time). Throws with the reason. */
export function checkStep(step: unknown): asserts step is Step {
  if (!isObj(step) || typeof step.op !== 'string') throw new Error('it has no operation.');
  const op = getOp(step.op);
  if (!op) throw new Error(`the operation “${step.op}” is unknown to this Toolbox.`);
  if (step.scope !== undefined) checkScope(step.scope);
  if (step.when !== undefined) checkCondition(step.when);
  if (step.off !== undefined && typeof step.off !== 'boolean') throw new Error('its on/off switch must be true or false.');
  const opts = stepOptions(step as Step);
  const known = new Set(op.options.map((o) => o.key));
  for (const k of Object.keys(opts)) if (!known.has(k)) throw new Error(`${op.name} has no option “${k}”.`);
  checkOptions(op, Object.fromEntries(Object.entries(opts).filter(([, v]) => v !== ASK)));
}

const stepLabel = (i: number, s: unknown) => {
  const op = isObj(s) && typeof s.op === 'string' ? getOp(s.op) : undefined;
  return `Step ${i + 1}${op ? ` (${op.name})` : ''}`;
};

/** Checks a whole recipe; throws "Step 2 (Transpose): …" for a bad step. */
export function checkRecipe(r: unknown): asserts r is Recipe {
  if (!isObj(r)) throw new Error('This is not a recipe file.');
  if (r.app !== 'miditools' || r.kind !== 'recipe') throw new Error('This is not a Miditools recipe (.mtrecipe) file.');
  if (r.schemaVersion !== RECIPE_VERSION)
    throw new Error(`This recipe has schema version ${JSON.stringify(r.schemaVersion)}; this Toolbox reads version ${RECIPE_VERSION} only.`);
  if (typeof r.name !== 'string' || !r.name.trim()) throw new Error('The recipe has no name.');
  if (typeof r.created !== 'string') throw new Error('The recipe has no creation date.');
  if (r.description !== undefined && typeof r.description !== 'string') throw new Error('The recipe description must be text.');
  if (r.naming !== undefined && typeof r.naming !== 'string') throw new Error('The naming pattern must be text.');
  if (!Array.isArray(r.steps)) throw new Error('The recipe has no list of steps.');
  r.steps.forEach((s, i) => {
    try {
      checkStep(s);
    } catch (e) {
      throw new Error(`${stepLabel(i, s)}: ${(e as Error).message}`);
    }
  });
}

/** Reads a `.mtrecipe` file. Another schema version is refused, not migrated. */
export function parseRecipe(json: string): Recipe {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    throw new Error('This recipe file is not valid JSON.');
  }
  checkRecipe(data);
  return data;
}

export function serializeRecipe(r: Recipe): string {
  checkRecipe(r);
  const { app, kind, schemaVersion, created, name, description, naming, steps } = r;
  return `${JSON.stringify({ app, kind, schemaVersion, created, name, description, naming, steps }, null, 2)}\n`;
}

/**
 * Which history steps go into a recipe. Every step is an operation today; hand edits (proposal §10) belong to one
 * file and will be filtered out here once they are steps.
 */
export const isRecipeStep = (s: Step): boolean => !!getOp(s.op);

export function recipeFromHistory(steps: Step[], name: string, description?: string, now = new Date()): Recipe {
  const r: Recipe = {
    app: 'miditools',
    kind: 'recipe',
    schemaVersion: RECIPE_VERSION,
    created: now.toISOString().replace(/\.\d{3}Z$/, 'Z'),
    name: name.trim(),
    ...(description?.trim() ? { description: description.trim() } : {}),
    steps: structuredClone(steps.filter(isRecipeStep)),
  };
  checkRecipe(r);
  return r;
}

export interface Variable {
  /** Index of the step in the recipe. */
  step: number;
  key: string;
  /** "Transpose: Semitones", for the form. */
  label: string;
  spec: OptionSpec;
}

/** The options set to `"?"`, in step order. Switched-off steps ask nothing. */
export function variables(r: Recipe): Variable[] {
  const out: Variable[] = [];
  r.steps.forEach((s, step) => {
    const op = getOp(s.op);
    if (!op || s.off) return;
    for (const spec of op.options) if (s[spec.key] === ASK) out.push({ step, key: spec.key, label: `${op.name}: ${spec.label}`, spec });
  });
  return out;
}

export const varKey = (v: { step: number; key: string }) => `${v.step}.${v.key}`;

/** The recipe with every variable filled from `values` (keyed by `varKey`); throws on a missing or bad value. */
export function bindVariables(r: Recipe, values: Record<string, unknown>): Recipe {
  const out = structuredClone(r);
  for (const v of variables(r)) {
    const val = values[varKey(v)];
    if (val === undefined || val === ASK) throw new Error(`Give a value for ${v.label}.`);
    out.steps[v.step][v.key] = val;
  }
  checkRecipe(out);
  return out;
}

/** Recipe names as they appear in file names: "Clean up a DAW export" → "clean-up-a-daw-export". */
export const slug = (s: string): string =>
  s.toLowerCase().replace(/[?]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'recipe';

/**
 * The first free name: `base`, else `base-2`, `base-3`… Compared case-insensitively because Windows and macOS
 * folders are; `taken` holds lower-case names and gets the chosen one added.
 */
export function uniqueName(base: string, taken: Set<string>): string {
  let name = base;
  for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base}-${n}`;
  taken.add(name.toLowerCase());
  return name;
}

export interface NameContext {
  /** The input file's name, without `.mid`. */
  name: string;
  /** The recipe's name (slugged in the result). */
  recipe: string;
  /** The name the operations gave this output, e.g. "song-ch10". */
  output?: string;
  /** 1–16, when the output plays on one channel. */
  channel?: number;
  /** The output's track name, when it has one playing track. */
  track?: string;
  /** 1-based position among the input's outputs, when there are several. */
  index?: number;
}

const safe = (s: string) => s.replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').trim();

/**
 * Applies a naming pattern (`{name}`, `{recipe}`, `{output}`, `{channel}`, `{track}`, `{n}`) and makes the name
 * unique in `taken`. A part of the pattern (between `-`, `_`, space or `.`) whose placeholder has no value is
 * left out, so "{name}-ch{channel}" names an unsplit file "song", not "song-ch".
 */
export function outputName(pattern: string, ctx: NameContext, taken: Set<string>): string {
  const vals: Record<string, string | undefined> = {
    name: ctx.name,
    recipe: slug(ctx.recipe),
    output: ctx.output ?? ctx.name,
    channel: ctx.channel !== undefined ? String(ctx.channel) : undefined,
    track: ctx.track || undefined,
    n: ctx.index !== undefined ? String(ctx.index) : undefined,
  };
  const parts = pattern.split(/([-_ .])/);
  let out = '';
  for (let i = 0; i < parts.length; i += 2) {
    let missing = false;
    const text = parts[i].replace(/\{(\w+)\}/g, (m, k: string) => {
      if (!(k in vals)) return m;
      const v = vals[k];
      if (v === undefined) missing = true;
      return v ?? '';
    });
    if (missing || !text) continue;
    out += (out && i > 0 ? parts[i - 1] : '') + text;
  }
  return uniqueName(safe(out) || safe(ctx.name) || 'output', taken);
}
