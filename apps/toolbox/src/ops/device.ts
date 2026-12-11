/**
 * Device awareness (proposal §7 Mapping and Device, §9): map drums to a device, check a file against a device's
 * profile, and fit it. Profiles come from the step's context by id, so these stay pure; data a profile lacks
 * (sequencer limits, mostly) is reported as missing, never guessed.
 */
import { GENERAL_MIDI_ID, drumVoices, generalMidi, noteName, polyphony, voiceForNote, voiceNote, type DeviceProfile } from '@miditools/core';
import { channelsOf, fileLength, isChannelEvent, isDrumTrack, meterMap, pairNotes, ppqOf, trackName, type Note } from '../notes';
import type { MidiFileModel, NamedFile, Operation, Problem, Scope, Step } from '../types';
import { splitEveryBars } from './arrange';
import { GRIDS, quantize } from './timing';
import { closeVoices } from './closevoice';
import { deviceLabel, profileFor } from './profile';
import { Editor, noteInScope, parsePairs, perFile, plural, remapPitches, result, str } from './util';

/** The device's note for a sound of the source map, through the shared voice ids; `_alt` and its base stand in for each other. */
export function targetNote(src: DeviceProfile, tgt: DeviceProfile, note: number): number | null {
  const v = voiceForNote(src, note);
  return v ? voiceTarget(tgt, v) : null;
}

const voiceTarget = (tgt: DeviceProfile, v: string): number | null =>
  voiceNote(tgt, v) ?? (v.endsWith('_alt') ? voiceNote(tgt, v.slice(0, -4)) : voiceNote(tgt, `${v}_alt`));

/**
 * The device's note for a sound, or else for the nearest sound it has (`closeVoices`); `close` is set when a stand-in
 * was used, so the user is told.
 */
export function nearNote(src: DeviceProfile, tgt: DeviceProfile, note: number): { note: number; close: boolean } | null {
  const v = voiceForNote(src, note);
  if (!v) return null;
  const exact = voiceTarget(tgt, v);
  if (exact !== null) return { note: exact, close: false };
  for (const c of closeVoices(v)) {
    const n = voiceTarget(tgt, c);
    if (n !== null) return { note: n, close: true };
  }
  return null;
}

/** Names every stand-in, so a closest sound never replaces one silently. */
const closestWarning = (pairs: [number, number][], src: DeviceProfile, tgt: DeviceProfile): string =>
  `Closest sound used for ${pairs.map(([a, b]) => `${soundLabel(src, a)} → ${soundLabel(tgt, b)}`).join(', ')}.`;

/** A note for people on a device: "42 Closed hi-hat", or "note 90". */
export const soundLabel = (p: DeviceProfile, n: number): string => (noteName(p, n) ? `${n} ${noteName(p, n)}` : `note ${n}`);

export interface DrumMapRow {
  note: number;
  count: number;
  /** Name of the sound in the source map, or null when the source has none for this note. */
  source: string | null;
  /** The target note the voices give, or null. */
  auto: number | null;
  /** `auto` is a close sound standing in for one the device lacks. */
  close: boolean;
  /** The note it becomes: the override, else `auto`, else unchanged (null). */
  target: number | null;
}

/** Drum tracks of a file (channel 10, or named like one). */
const drumTrackSet = (file: MidiFileModel) => new Set(file.tracks.flatMap((t, i) => (isDrumTrack(t) ? [i] : [])));

/** One row per drum note in the file: what the voices map it to, and what the overrides make of that. */
export function drumMapRows(file: MidiFileModel, src: DeviceProfile, tgt: DeviceProfile, overrides: Map<number, number>, scope?: Scope, close = true): DrumMapRow[] {
  const drums = drumTrackSet(file);
  const counts = new Map<number, number>();
  for (const n of pairNotes(file)) if (drums.has(n.track) && noteInScope(scope, n)) counts.set(n.pitch, (counts.get(n.pitch) ?? 0) + 1);
  return [...counts].sort((a, b) => a[0] - b[0]).map(([note, count]) => {
    const near = close ? nearNote(src, tgt, note) : null;
    const auto = close ? (near?.note ?? null) : targetNote(src, tgt, note);
    return { note, count, source: noteName(src, note), auto, close: !!near?.close, target: overrides.get(note) ?? auto };
  });
}

export const mapToDevice: Operation = {
  id: 'mapToDevice',
  name: 'Map to device',
  group: 'mapping',
  description:
    'Turn a General MIDI drum part (or another device’s drum map) into this device’s notes, sound by sound. A sound the device does not have goes to the closest one it has (electric snare to snare), unless you switch that off; adjust the table to send a sound elsewhere. Sounds with nothing close stay as they are and are listed.',
  options: [
    { key: 'device', label: 'Device', type: 'device' },
    { key: 'from', label: 'From the drum map of', type: 'device' },
    { key: 'close', label: 'Use the closest sound when the device lacks one', type: 'boolean' },
    { key: 'overrides', label: 'Changes to the table: from=to pairs, e.g. 40=38', type: 'text' },
  ],
  defaults: { device: GENERAL_MIDI_ID, from: GENERAL_MIDI_ID, close: true, overrides: '' },
  scoped: true,
  apply: perFile(({ name, file }, o, scope, ctx) => {
    const tgt = profileFor(ctx, str(o, 'device'));
    const src = profileFor(ctx, str(o, 'from'));
    const { pairs, bad } = parsePairs(str(o, 'overrides'), (n) => Number.isInteger(n) && n >= 0 && n <= 127);
    if (bad !== undefined) return result([{ name, file: structuredClone(file) }], 0, 'Nothing changed', [`Could not read “${bad}” in the table changes: write pairs of note numbers like 40=38, separated by commas.`]);
    const rows = drumMapRows(file, src, tgt, new Map(pairs), scope, o.close !== false);
    if (!rows.length) return result([{ name, file: structuredClone(file) }], 0, 'No drum notes to map');
    const map = new Map(rows.flatMap((r) => (r.target === null ? [] : [[r.note, r.target] as [number, number]])));
    const drums = drumTrackSet(file);
    const skip = new Set(file.tracks.flatMap((_, i) => (drums.has(i) ? [] : [i])));
    const r = remapPitches(file, scope, (p) => map.get(p) ?? p, skip);
    const left = rows.filter((x) => x.target === null);
    const warnings = left.length ? [`No sound on the ${deviceLabel(tgt)} for ${left.map((x) => soundLabel(src, x.note)).join(', ')}: left as ${left.length === 1 ? 'it was' : 'they were'}.`] : [];
    const near = rows.filter((x) => x.close && x.target === x.auto);
    if (near.length) warnings.push(closestWarning(near.map((x) => [x.note, x.auto!]), src, tgt));
    return result([{ name, file: r.file }], r.moved, r.moved ? `${plural(r.moved, 'drum note')} mapped from ${deviceLabel(src)} to the ${deviceLabel(tgt)}` : `Every drum note already plays the same sound on the ${deviceLabel(tgt)}`, warnings);
  }),
};

// ── checking ──

/**
 * Which tracks play the device's drums and which its melodic part(s): drum tracks to the drums, the others to the
 * melodic part. A device with only one kind gets the tracks of that kind, or every track when the file has none.
 */
function partsOf(file: MidiFileModel, p: DeviceProfile): { drum: number[]; melodic: number[] } {
  const hasDrums = drumVoices(p).length > 0;
  const melodic = p.engine?.pitch_mode !== 'fixed' && p.engine?.device_type !== 'drum_machine';
  const playing = file.tracks.flatMap((t, i) => (t.events.some((e) => e.ev.type === 'noteOn') ? [i] : []));
  const drumTracks = playing.filter((i) => isDrumTrack(file.tracks[i]));
  const others = playing.filter((i) => !drumTracks.includes(i));
  if (hasDrums && melodic) return { drum: drumTracks, melodic: others };
  if (hasDrums) return { drum: drumTracks.length ? drumTracks : playing, melodic: [] };
  if (melodic) return { drum: [], melodic: others.length ? others : playing };
  return { drum: [], melodic: [] };
}

/** Channels (0–15) the device's drum voices and melodic voices listen on, from the profile's voices. */
function deviceChannels(p: DeviceProfile): { drum: number[]; melodic: number[] } {
  const drum = new Set<number>();
  const melodic = new Set<number>();
  for (const v of Object.values(p.voices)) if (v.channel) (v.note === null ? melodic : drum).add(v.channel - 1);
  return { drum: [...drum].sort((a, b) => a - b), melodic: [...melodic].sort((a, b) => a - b) };
}

const RESOLUTION_GRIDS: Record<string, string> = { '4th': '1/4', '8th': '1/8', '8th_triplet': '1/8T', '16th': '1/16', '16th_triplet': '1/16T', '32nd': '1/32' };

/** The step grids and the longest pattern, when the profile has sequencer data. */
function sequencerOf(p: DeviceProfile, file: MidiFileModel) {
  const s = p.sequencer;
  const grids = (s?.step_resolutions ?? []).map((r) => RESOLUTION_GRIDS[r]).filter(Boolean);
  if (!grids.length && !s?.pattern_steps) return null;
  const ppq = ppqOf(file);
  const finest = grids.length ? grids.reduce((a, b) => (GRIDS[b] < GRIDS[a] ? b : a)) : null;
  const step = (grids.includes('1/16') || !finest ? GRIDS['1/16'] : GRIDS[finest]) * ppq;
  return { grids, finest, maxTicks: s?.pattern_steps ? s.pattern_steps[1] * step : null, ppq };
}

/** Notes of a track that start together with an earlier one (a chord), for a part that plays one note at a time. */
function chordNotes(notes: Note[], ppq: number): Note[] {
  const tol = Math.round(ppq / 48);
  const groups = new Map<string, Note[]>();
  for (const n of notes) {
    const k = `${n.track}:${n.ch}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(n);
  }
  const drop: Note[] = [];
  for (const g of groups.values()) {
    g.sort((a, b) => a.start - b.start || b.pitch - a.pitch);
    for (let i = 0; i < g.length; ) {
      let j = i + 1;
      while (j < g.length && g[j].start - g[i].start <= tol) j++;
      // The highest note of each chord stays: it is the melody line.
      const chord = g.slice(i, j).sort((a, b) => b.pitch - a.pitch);
      drop.push(...chord.slice(1));
      i = j;
    }
  }
  return drop;
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const pitchName = (p: number) => `${NOTE_NAMES[p % 12]}${Math.floor(p / 12) - 1}`;
const tracksLabel = (file: MidiFileModel, ix: number[]) => ix.map((i) => trackName(file.tracks[i]) || `track ${i + 1}`).join(', ');
const chList = (chs: number[]) => (chs.length === 1 ? `channel ${chs[0] + 1}` : `channels ${chs.map((c) => c + 1).join(', ')}`);

/** What won't play as intended on the device (proposal §9), each with the step that fixes it where one can. */
export function deviceFindings(file: MidiFileModel, p: DeviceProfile): Problem[] {
  const dev = deviceLabel(p);
  const id = p.id;
  const parts = partsOf(file, p);
  const notes = pairNotes(file);
  const inDrums = new Set(parts.drum);
  const inMelodic = new Set(parts.melodic);
  const out: Problem[] = [];

  const range = p.engine?.note_range;
  if (range) {
    const outside = notes.filter((n) => inMelodic.has(n.track) && (n.pitch < range[0] || n.pitch > range[1]));
    if (outside.length)
      out.push({
        id: 'device-range',
        title: `Notes outside the ${dev}’s range`,
        detail: `${plural(outside.length, 'note')} lie outside ${range[0]}–${range[1]} (${pitchName(range[0])}–${pitchName(range[1])}); Fix folds them in by octaves.`,
        count: outside.length,
        fix: { op: 'limitRange', scope: { tracks: parts.melodic }, low: range[0], high: range[1], mode: 'fold', skipDrums: false },
      });
  }

  const silent = notes.filter((n) => inDrums.has(n.track) && noteName(p, n.pitch) === null);
  if (silent.length) {
    const pitches = [...new Set(silent.map((n) => n.pitch))].sort((a, b) => a - b);
    const mappable = pitches.filter((n) => nearNote(generalMidi(), p, n) !== null);
    out.push({
      id: 'device-drum-voices',
      title: `Drum notes with no sound on the ${dev}`,
      detail: `${plural(silent.length, 'note')} (${pitches.map((n) => soundLabel(generalMidi(), n)).join(', ')}) ${silent.length === 1 ? 'plays' : 'play'} nothing on the ${dev}.${
        mappable.length ? ` Fix maps ${mappable.length === pitches.length ? 'them' : mappable.join(', ')} from General MIDI by sound, or to the closest sound the ${dev} has.` : ' Pick a sound for them in Map to device.'
      }`,
      count: silent.length,
      ...(mappable.length ? { fix: { op: 'fitToDevice', device: id, only: 'drums' } } : {}),
    });
  }

  if (polyphony(p) === 1) {
    const chords = chordNotes(notes.filter((n) => inMelodic.has(n.track)), ppqOf(file));
    if (chords.length)
      out.push({
        id: 'device-mono',
        title: `Chords sent to the ${dev}, which plays one note at a time`,
        detail: `${plural(chords.length, 'note')} ${chords.length === 1 ? 'starts' : 'start'} together with another; Fix keeps the highest note of each chord.`,
        count: chords.length,
        fix: { op: 'fitToDevice', device: id, only: 'mono' },
      });
  }

  const chans = deviceChannels(p);
  const wrong: number[] = [];
  const wrongChannels = new Set<number>();
  for (const [kind, ix] of [['drum', parts.drum], ['melodic', parts.melodic]] as const) {
    const want = chans[kind];
    if (!want.length) continue;
    for (const i of ix) {
      const bad = channelsOf(file.tracks[i]).filter((c) => !want.includes(c));
      if (bad.length) {
        wrong.push(i);
        bad.forEach((c) => wrongChannels.add(c));
      }
    }
  }
  if (wrong.length) {
    const listen = [...new Set([...(parts.drum.some((i) => wrong.includes(i)) ? chans.drum : []), ...(parts.melodic.some((i) => wrong.includes(i)) ? chans.melodic : [])])];
    out.push({
      id: 'device-channels',
      title: `Parts on channels the ${dev} doesn’t use`,
      detail: `${tracksLabel(file, wrong)} ${wrong.length === 1 ? 'plays' : 'play'} on ${chList([...wrongChannels].sort((a, b) => a - b))}; the ${dev} listens on ${chList(listen)}.`,
      count: wrong.length,
      fix: { op: 'fitToDevice', device: id, only: 'channels' },
    });
  }

  const seq = sequencerOf(p, file);
  if (!seq)
    out.push({
      id: 'device-no-sequencer',
      title: 'No sequencer data for this device',
      detail: `Step grid and pattern length are not checked: the ${dev} profile has no sequencer limits yet.`,
      count: 0,
    });
  else {
    const all = notes.filter((n) => inDrums.has(n.track) || inMelodic.has(n.track));
    if (seq.finest) {
      const off = all.filter((n) => !seq.grids.some((g) => Math.abs(n.start / (GRIDS[g] * seq.ppq) - Math.round(n.start / (GRIDS[g] * seq.ppq))) < 1e-6));
      if (off.length)
        out.push({
          id: 'device-grid',
          title: `Timing finer than the ${dev}’s step grid`,
          detail: `${plural(off.length, 'note')} ${off.length === 1 ? 'starts' : 'start'} between the steps (${seq.grids.join(', ')}); Fix quantizes to ${seq.finest}.`,
          count: off.length,
          fix: { op: 'quantize', grid: seq.finest, strength: 100, swing: 50, ends: 'start', window: 100 },
        });
    }
    const length = fileLength(file).ticks;
    if (seq.maxTicks !== null && length > seq.maxTicks) {
      const m = meterMap(file)[0];
      const bar = (seq.ppq * 4 * m.num) / m.den;
      const bars = Math.floor(seq.maxTicks / bar);
      out.push({
        id: 'device-pattern-length',
        title: `Longer than a ${dev} pattern`,
        detail: `A pattern holds at most ${p.sequencer!.pattern_steps![1]} steps${bars ? ` (${plural(bars, 'bar')})` : ''}; ${bars ? 'Fix splits the file into patterns.' : 'split it by hand.'}`,
        count: 1,
        ...(bars ? { fix: { op: 'fitToDevice', device: id, only: 'patterns' } } : {}),
      });
    }
  }
  return out;
}

export const checkDevice: Operation = {
  id: 'checkDevice',
  name: 'Check for device',
  group: 'device',
  description: 'Report what won’t play as intended on a device: notes outside its range, drum notes with no sound, chords to a mono synth, wrong channels, timing finer than its step grid. Changes nothing.',
  options: [{ key: 'device', label: 'Device', type: 'device' }],
  defaults: { device: GENERAL_MIDI_ID },
  scoped: false,
  apply: perFile(({ name, file }, o, _s, ctx) => {
    const p = profileFor(ctx, str(o, 'device'));
    const findings = deviceFindings(file, p);
    const real = findings.filter((f) => f.count > 0);
    return {
      outputs: [{ name, file }],
      changed: 0,
      summary: real.length ? `${plural(real.length, 'finding')} for the ${deviceLabel(p)}` : `Plays as intended on the ${deviceLabel(p)}`,
      warnings: findings.map((f) => `${f.title}: ${f.detail}`),
      findings,
    };
  }),
};

// ── fitting ──

const FIT_PARTS: [string, string][] = [
  ['all', 'Everything'],
  ['drums', 'Drum sounds'],
  ['channels', 'Channels'],
  ['range', 'Note range'],
  ['mono', 'One note at a time'],
  ['grid', 'Step grid'],
  ['patterns', 'Pattern length'],
];

export const fitToDevice: Operation = {
  id: 'fitToDevice',
  name: 'Fit to device',
  group: 'device',
  description:
    'Apply the fixes of Check for device in one step: drum sounds the device lacks mapped from General MIDI (or to the closest sound it has, named in the result), its channels, notes folded into its range, one note at a time for a mono synth, and its step grid and pattern length when the profile has them.',
  options: [
    { key: 'device', label: 'Device', type: 'device' },
    { key: 'only', label: 'Fit', type: 'select', choices: FIT_PARTS },
    { key: 'close', label: 'Use the closest sound when the device lacks one', type: 'boolean' },
  ],
  defaults: { device: GENERAL_MIDI_ID, only: 'all', close: true },
  scoped: false,
  apply: perFile(({ name, file }, o, _s, ctx) => {
    const p = profileFor(ctx, str(o, 'device'));
    const dev = deviceLabel(p);
    const only = str(o, 'only');
    const does = (k: string) => only === 'all' || only === k;
    const parts = partsOf(file, p);
    const perTrack = new Map<number, string[]>();
    const say = (t: number, s: string) => perTrack.set(t, [...(perTrack.get(t) ?? []), s]);
    const warnings: string[] = [];
    let changed = 0;
    let cur = structuredClone(file);

    if (does('drums') && parts.drum.length) {
      const gm = generalMidi();
      const lacking = new Set<number>();
      const stand = new Map<number, number>();
      const to = (n: number): number => {
        if (o.close === false) return targetNote(gm, p, n) ?? (lacking.add(n), n);
        const near = nearNote(gm, p, n);
        if (!near) return lacking.add(n), n;
        if (near.close) stand.set(n, near.note);
        return near.note;
      };
      for (const t of parts.drum) {
        const r = remapPitches(cur, { tracks: [t] }, (n) => (noteName(p, n) !== null ? n : to(n)));
        cur = r.file;
        if (r.moved) say(t, `${plural(r.moved, 'drum note')} mapped`);
        changed += r.moved;
      }
      if (lacking.size) warnings.push(`No sound on the ${dev} for ${[...lacking].sort((a, b) => a - b).map((n) => soundLabel(gm, n)).join(', ')}: left as ${lacking.size === 1 ? 'it was' : 'they were'}.`);
      if (stand.size) warnings.push(closestWarning([...stand].sort((a, b) => a[0] - b[0]), gm, p));
    }

    if (does('channels')) {
      const chans = deviceChannels(p);
      const ed = new Editor(cur);
      for (const [kind, ix] of [['drum', parts.drum], ['melodic', parts.melodic]] as const) {
        const want = chans[kind];
        if (!want.length) continue;
        for (const t of ix) {
          let n = 0;
          cur.tracks[t].events.forEach((e, i) => {
            if (!isChannelEvent(e.ev) || want.includes(e.ev.channel)) return;
            (ed.at([t, i]).ev as { channel: number }).channel = want[0];
            ed.touch(t);
            n++;
          });
          if (n) say(t, `moved to channel ${want[0] + 1}`);
          changed += n;
        }
      }
      cur = ed.done();
    }

    const range = p.engine?.note_range;
    if (does('range') && range) {
      for (const t of parts.melodic) {
        const r = remapPitches(cur, { tracks: [t] }, (q) => {
          while (q < range[0]) q += 12;
          while (q > range[1]) q -= 12;
          return q >= range[0] ? q : null;
        });
        cur = r.file;
        if (r.moved) say(t, `${plural(r.moved, 'note')} folded into ${range[0]}–${range[1]}`);
        if (r.dropped) say(t, `${plural(r.dropped, 'note')} dropped (the range is too narrow to fold into)`);
        changed += r.moved + r.dropped;
      }
    }

    if (does('mono') && polyphony(p) === 1) {
      const melodic = new Set(parts.melodic);
      const drop = chordNotes(pairNotes(cur).filter((n) => melodic.has(n.track)), ppqOf(cur));
      if (drop.length) {
        const ed = new Editor(cur);
        for (const n of drop) {
          ed.remove(n.on);
          if (n.off) ed.remove(n.off);
        }
        cur = ed.done();
        for (const t of melodic) {
          const k = drop.filter((n) => n.track === t).length;
          if (k) say(t, `${plural(k, 'chord note')} removed (one note at a time)`);
        }
        changed += drop.length;
      }
    }

    const seq = sequencerOf(p, cur);
    let outputs: NamedFile[] = [];
    if (!seq) {
      if (does('grid') || does('patterns')) warnings.push(`No sequencer data for this device: step grid and pattern length were left as they are.`);
    } else {
      if (does('grid') && seq.finest) {
        const tracks = [...parts.drum, ...parts.melodic];
        const r = quantize.apply([{ name, file: cur }], { ...quantize.defaults, grid: seq.finest }, { tracks });
        cur = r.outputs[0].file;
        if (r.changed) tracks.forEach((t) => say(t, `quantized to ${seq.finest}`));
        changed += r.changed;
      }
      if (does('patterns') && seq.maxTicks !== null && fileLength(cur).ticks > seq.maxTicks) {
        const m = meterMap(cur)[0];
        const bars = Math.floor(seq.maxTicks / ((seq.ppq * 4 * m.num) / m.den));
        if (bars) {
          const r = splitEveryBars.apply([{ name, file: cur }], { bars });
          outputs = r.outputs;
          changed += r.changed;
          warnings.push(`Split into ${plural(r.outputs.length, 'pattern')} of ${plural(bars, 'bar')}.`);
        } else warnings.push(`A ${dev} pattern is shorter than one bar: split the file by hand.`);
      }
    }
    if (!outputs.length) outputs = [{ name, file: cur }];
    const summary = [...perTrack].sort((a, b) => a[0] - b[0]).map(([t, s]) => `${trackName(file.tracks[t]) || `Track ${t + 1}`}: ${s.join(', ')}`).join('; ');
    return result(outputs, changed, summary || `Already fits the ${dev}`, warnings);
  }),
};

/** Device ids a list of steps names (in `device` options), for loading their profiles before a run. */
export function devicesOf(steps: Step[], ops: (id: string) => Operation | undefined): string[] {
  const ids = new Set<string>();
  for (const s of steps) for (const spec of ops(s.op)?.options ?? []) if (spec.type === 'device' && typeof s[spec.key] === 'string' && s[spec.key] && s[spec.key] !== '?') ids.add(s[spec.key] as string);
  return [...ids];
}
