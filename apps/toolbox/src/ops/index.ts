/** The operation library and the runner of one step (switch, condition, scope and option checks). */
import { channelsOf, fileLength, isDrumTrack } from '../notes';
import { stepOptions, type Condition, type MidiFileModel, type NamedFile, type OpContext, type OpResult, type Operation, type Options, type Scope, type Step } from '../types';
import { EVENT_KINDS, changeChannel, moveTempoMap, removeEmptyTracks, removeEvents } from './channels';
import { fixOverlaps, fixStuckNotes, removeDuplicates, transpose, velocity } from './notes';
import { convertType, extractTrack, merge, splitPerChannel, splitPerTrack } from './structure';
import { quantize, scaleTempo, setTempo } from './timing';
import { combine, plural } from './util';
import { extractRange, join, repeat, splitAtMarkers, splitAtSilence, splitEveryBars, splitPerDrumVoice, splitPerPort } from './arrange';
import { fixLengths, foldToScale, humanize, limitRange, mapDrums, remapNote } from './pitch';
import { changePpq, flattenTempo, insertSilence, removeSilence, setMeter, shift, timeScale, trim } from './retime';
import { renameTracks, reorderTracks, thinCc } from './tracks';
import { checkDevice, fitToDevice, mapToDevice } from './device';

export { EVENT_KINDS };

export const OPERATIONS: Operation[] = [
  splitPerChannel,
  splitPerTrack,
  extractTrack,
  splitPerPort,
  splitPerDrumVoice,
  splitAtMarkers,
  splitEveryBars,
  splitAtSilence,
  merge,
  join,
  extractRange,
  repeat,
  convertType,
  transpose,
  foldToScale,
  limitRange,
  velocity,
  fixLengths,
  removeDuplicates,
  fixStuckNotes,
  fixOverlaps,
  humanize,
  quantize,
  shift,
  trim,
  insertSilence,
  removeSilence,
  setTempo,
  scaleTempo,
  flattenTempo,
  timeScale,
  setMeter,
  changePpq,
  changeChannel,
  renameTracks,
  removeEmptyTracks,
  removeEvents,
  thinCc,
  reorderTracks,
  moveTempoMap,
  mapDrums,
  remapNote,
  mapToDevice,
  checkDevice,
  fitToDevice,
];

const BY_ID = new Map(OPERATIONS.map((o) => [o.id, o]));

export function getOp(id: string): Operation | undefined {
  return BY_ID.get(id);
}

/** Checks option values against the operation's option list; throws with a message a musician can act on. */
export function checkOptions(op: Operation, options: Options): void {
  for (const spec of op.options) {
    const v = options[spec.key];
    const what = `${op.name}: “${spec.label}”`;
    if (v === '?') throw new Error(`${what} is asked when the recipe runs; give it a value first.`);
    if (v === undefined) continue;
    switch (spec.type) {
      case 'number':
        if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${what} must be a number.`);
        if ((spec.min !== undefined && v < spec.min) || (spec.max !== undefined && v > spec.max)) throw new Error(`${what} must be between ${spec.min} and ${spec.max}.`);
        break;
      case 'select':
        if (!spec.choices.some(([c]) => c === String(v))) throw new Error(`${what} must be one of ${spec.choices.map(([c]) => c).join(', ')}.`);
        break;
      case 'boolean':
        if (typeof v !== 'boolean') throw new Error(`${what} must be on or off.`);
        break;
      case 'eventTypes':
        if (!Array.isArray(v) || v.some((x) => !EVENT_KINDS.some(([k]) => k === x))) throw new Error(`${what} must list event kinds from: ${EVENT_KINDS.map(([k]) => k).join(', ')}.`);
        break;
      case 'channels':
        if (!Array.isArray(v) || v.some((x) => !Number.isInteger(x) || x < 1 || x > 16)) throw new Error(`${what} must list channels 1–16.`);
        break;
      case 'text':
        if (typeof v !== 'string') throw new Error(`${what} must be text.`);
        break;
      case 'device':
        if (typeof v !== 'string' || !(v === '' ? spec.none : /^[a-z][a-z0-9]{0,15}$/.test(v))) throw new Error(`${what} must be a device profile id, like tr8s.`);
        break;
    }
  }
}

const intersect = (a: number[] | undefined, b: number[]): number[] => (a?.length ? a.filter((x) => b.includes(x)) : b);
const scopeIsSet = (s?: Scope) => !!(s && (s.tracks?.length || s.channels?.length || s.range));

/**
 * Whether a step's condition holds for a file and, for a scoped operation, the scope narrowed by it. A condition
 * on drum tracks or a channel narrows a scoped operation to them; an unscoped operation runs on the whole file
 * when the file has such tracks or uses that channel.
 */
function gate(file: NamedFile['file'], when: Condition | undefined, scope: Scope | undefined): { skip?: string; scope?: Scope } {
  if (!when) return { scope };
  if (when.longerThanBars !== undefined && fileLength(file).bars <= when.longerThanBars) return { skip: `not longer than ${plural(when.longerThanBars, 'bar')}` };
  const s: Scope = { ...scope };
  if (when.drumTracks) {
    const drums = file.tracks.flatMap((t, i) => (isDrumTrack(t) ? [i] : []));
    s.tracks = intersect(scope?.tracks, drums);
    if (!s.tracks.length) return { skip: 'no drum tracks' };
  }
  if (when.channel !== undefined) {
    const ch = when.channel - 1;
    if (!file.tracks.some((t) => channelsOf(t).includes(ch))) return { skip: `nothing on channel ${when.channel}` };
    s.channels = intersect(scope?.channels, [ch]);
    if (!s.channels.length) return { skip: `channel ${when.channel} is outside the step's channels` };
  }
  return { scope: s };
}

const skipped = (f: NamedFile, why: string): OpResult => ({ outputs: [f], changed: 0, summary: `Skipped: ${why}`, warnings: [] });

/**
 * Runs one step on the current files. A switched-off step passes them through; a step whose condition fails leaves
 * a file unchanged. Throws on an unknown operation, an option still asked at run time (`"?"`) or a bad value.
 * Device profiles come from `ctx`; a step naming one that is not there fails with the device's id.
 */
export function runStep(inputs: NamedFile[], step: Step, ctx?: OpContext): OpResult {
  const original = new Map<MidiFileModel, MidiFileModel>();
  const marked = inputs.map((f) => {
    const m = chunksAtEnd(f.file);
    if (m !== f.file) original.set(m, f.file);
    return m === f.file ? f : { ...f, file: m };
  });
  const r = runOp(marked, step, ctx);
  return { ...r, outputs: r.outputs.map((f) => (original.has(f.file) ? { ...f, file: original.get(f.file)! } : settleChunks(f))) };
}

/**
 * Unknown chunks after the last track (Yamaha XF's XFKM, for instance) stay after the last track when an operation
 * adds or removes tracks: they are marked as "at the end" for the operation and placed after its last track again.
 */
function chunksAtEnd(file: MidiFileModel): MidiFileModel {
  const n = file.tracks.length;
  return file.chunks.some((c) => c.afterTrack >= n) ? { ...file, chunks: file.chunks.map((c) => (c.afterTrack >= n ? { ...c, afterTrack: Infinity } : c)) } : file;
}
function settleChunks(f: NamedFile): NamedFile {
  const n = f.file.tracks.length;
  if (!f.file.chunks.some((c) => c.afterTrack > n)) return f;
  return { ...f, file: { ...f.file, chunks: f.file.chunks.map((c) => (c.afterTrack > n ? { ...c, afterTrack: n } : c)) } };
}

function runOp(inputs: NamedFile[], step: Step, ctx?: OpContext): OpResult {
  const op = getOp(step.op);
  if (!op) throw new Error(`Unknown operation “${step.op}”.`);
  if (step.off) return { outputs: inputs, changed: 0, summary: 'Switched off', warnings: [] };
  const options = { ...op.defaults, ...stepOptions(step) };
  checkOptions(op, options);
  const note = !op.scoped && scopeIsSet(step.scope) ? [`${op.name} always works on the whole file; the selection was not used.`] : [];
  if (op.multiInput) {
    const pass = inputs.filter((f) => !gate(f.file, step.when, step.scope).skip);
    if (!pass.length) return { outputs: inputs, changed: 0, summary: 'Skipped: the condition holds for no file', warnings: note };
    const r = op.apply(pass, options, undefined, ctx);
    return { ...r, outputs: [...r.outputs, ...inputs.filter((f) => !pass.includes(f))], warnings: [...note, ...r.warnings] };
  }
  const r = combine(
    inputs.map((f) => {
      const g = gate(f.file, step.when, step.scope);
      return { name: f.name, r: g.skip ? skipped(f, g.skip) : op.apply([f], options, op.scoped ? g.scope : undefined, ctx) };
    }),
  );
  return note.length ? { ...r, warnings: [...note, ...r.warnings] } : r;
}
