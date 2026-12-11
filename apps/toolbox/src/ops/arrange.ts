/** Splitting into sections, ports and drum voices; joining, extracting and repeating (proposal §7, Structure). */
import { barPosition, barTick, channelsOf, fileLength, isChannelEvent, isDrumTrack, isNoteOff, isNoteOn, meterMap, pairNotes, ppqOf, tempoAt, tempoMap } from '../notes';
import type { EventData, MidiFileModel, NamedFile, Operation, TEvent, Track } from '../types';
import { noteName } from '@miditools/core';
import { drumLabel, gmDrumName } from './gmdrums';
import { profileFor } from './profile';
import { barEnd } from './retime';
import { tempoEvent } from './timing';
import { clone, num, perFile, plural, result, safeName, sliceFile, str, uniqueNames } from './util';

const TIMING = new Set(['setTempo', 'timeSignature']);
const holdsTiming = (t: Track) => t.events.some((e) => TIMING.has(e.ev.type));

/**
 * One file per section between cut ticks; names come from `label(index, start)`. Notes stay whole in the section
 * they start in; markers and text stay in the section they fall in, so nothing is lost at a cut.
 */
function sections(name: string, file: MidiFileModel, cuts: number[], label: (i: number, start: number) => string): NamedFile[] {
  const end = fileLength(file).ticks;
  const edges = [...new Set([0, ...cuts.filter((c) => c > 0 && c < end)])].sort((a, b) => a - b);
  return uniqueNames(edges.map((a, i) => ({ name: `${name}-${label(i, a)}`, file: sliceFile(file, a, edges[i + 1] ?? Infinity, false).file })));
}

const unsplit = (name: string, file: MidiFileModel, why: string) => result([{ name, file: clone(file) }], 0, why);

export const splitEveryBars: Operation = {
  id: 'splitEveryBars',
  name: 'Split every N bars',
  group: 'structure',
  description: 'Make one file per N bars, named like song-bars1-4. Each starts with the tempo, meter and sounds (program, controllers, bend, channel pressure) in effect there; notes, markers and text stay in the part they start in.',
  options: [{ key: 'bars', label: 'Bars per file', type: 'number', min: 1, max: 999, step: 1 }],
  defaults: { bars: 4 },
  scoped: false,
  apply: perFile(({ name, file }, o) => {
    const n = Math.max(1, Math.round(num(o, 'bars')));
    const total = fileLength(file).bars;
    if (total <= n) return unsplit(name, file, `Only ${plural(total, 'bar')}; nothing to split`);
    const meters = meterMap(file);
    const ppq = ppqOf(file);
    const cuts = Array.from({ length: Math.ceil(total / n) - 1 }, (_, k) => barTick(meters, ppq, (k + 1) * n));
    const outputs = sections(name, file, cuts, (i) => {
      const from = i * n + 1;
      const to = Math.min((i + 1) * n, total);
      return from === to ? `bar${from}` : `bars${from}-${to}`;
    });
    return result(outputs, outputs.length, `Split into ${plural(outputs.length, 'file')} of ${plural(n, 'bar')}`);
  }),
};

export const splitAtMarkers: Operation = {
  id: 'splitAtMarkers',
  name: 'Split at markers',
  group: 'structure',
  description: 'Make one file per marked section (verse, chorus…), named after its marker. Anything before the first marker becomes song-start. Each starts with the tempo, meter and sounds (program, controllers, bend, channel pressure) in effect there.',
  options: [],
  defaults: {},
  scoped: false,
  apply: perFile(({ name, file }) => {
    const marks = new Map<number, string>();
    for (const t of file.tracks) for (const e of t.events) if (e.ev.type === 'marker' && !marks.has(e.tick)) marks.set(e.tick, e.ev.text.trim());
    const cuts = [...marks.keys()].filter((t) => t > 0).sort((a, b) => a - b);
    if (!cuts.length) return unsplit(name, file, marks.size ? 'Only one marked section; nothing to split' : 'No markers; nothing to split');
    const notes = pairNotes(file);
    let outputs = sections(name, file, cuts, (_, a) => safeName(marks.get(a) || (a === 0 ? 'start' : 'section')));
    // A stretch before the first marker with nothing playing is just lead-in, not a section.
    if (!marks.has(0) && !notes.some((n) => n.start < cuts[0])) outputs = outputs.slice(1);
    return result(outputs, outputs.length, `Split into ${plural(outputs.length, 'file')} at ${plural(cuts.length, 'marker')}`);
  }),
};

export const splitAtSilence: Operation = {
  id: 'splitAtSilence',
  name: 'Split at silences',
  group: 'structure',
  description: 'Start a new file wherever nothing plays for at least N beats. The cut goes on the bar line before the next note when it falls inside the silence. Each file starts with the tempo, meter and sounds (program, controllers, bend, channel pressure) in effect there.',
  options: [{ key: 'beats', label: 'Silence of at least', type: 'number', min: 0.25, max: 256, step: 0.25, unit: 'beats' }],
  defaults: { beats: 4 },
  scoped: false,
  apply: perFile(({ name, file }, o) => {
    const ppq = ppqOf(file);
    const gap = num(o, 'beats') * ppq;
    const meters = meterMap(file);
    const notes = pairNotes(file).sort((a, b) => a.start - b.start);
    const cuts: number[] = [];
    let soundEnd = -Infinity;
    for (const n of notes) {
      if (soundEnd > -Infinity && n.start - soundEnd >= gap) {
        const bar = barTick(meters, ppq, Math.floor(barPosition(meters, ppq, n.start) + 1e-9));
        cuts.push(bar >= soundEnd ? bar : n.start);
      }
      soundEnd = Math.max(soundEnd, n.end);
    }
    if (!cuts.length) return unsplit(name, file, `No silence of ${plural(num(o, 'beats'), 'beat')} or more; nothing to split`);
    const outputs = sections(name, file, cuts, (i) => `part${i + 1}`);
    return result(outputs, outputs.length, `Split into ${plural(outputs.length, 'file')} at ${plural(cuts.length, 'silence')}`);
  }),
};

export const extractRange: Operation = {
  id: 'extractRange',
  name: 'Extract a range',
  group: 'structure',
  description: 'Keep only some bars, moved to the start. Tempo, meter and sounds (program, controllers, bend, channel pressure) in effect there are kept; markers, lyrics and text before the range are left out and counted.',
  options: [
    { key: 'from', label: 'From bar', type: 'number', min: 1, max: 9999, step: 1 },
    { key: 'to', label: 'To bar (included)', type: 'number', min: 1, max: 9999, step: 1 },
    { key: 'edges', label: 'Notes across the edges', type: 'select', choices: [['cut', 'Cut them at the edges'], ['whole', 'Keep them whole (if they start inside)']] },
  ],
  defaults: { from: 1, to: 4, edges: 'cut' },
  scoped: false,
  apply: perFile(({ name, file }, o) => {
    const from = num(o, 'from');
    const to = num(o, 'to');
    if (from > to) return result([{ name, file: clone(file) }], 0, 'Nothing extracted', ['From bar is after To bar: nothing extracted.']);
    const meters = meterMap(file);
    const ppq = ppqOf(file);
    const a = barTick(meters, ppq, from - 1);
    const b = barTick(meters, ppq, to);
    const cut = str(o, 'edges') === 'cut';
    const notes = pairNotes(file);
    const inside = notes.filter((n) => n.start >= a && n.start < b);
    const across = notes.filter((n) => (n.start < a && n.end > a) || (n.start >= a && n.start < b && n.end > b));
    const kept = inside.length + (cut ? across.filter((n) => n.start < a).length : 0);
    const { file: out, leftOut } = sliceFile(file, a, b, cut);
    const warnings = a >= fileLength(file).ticks ? [`The file ends before bar ${from}.`] : leftOut ? [leftOut] : [];
    const changed = notes.length - kept + (cut ? across.length : 0) + (a > 0 ? kept : 0);
    const cutNote = cut && across.length ? ` (${plural(across.length, 'note')} cut at the edges)` : '';
    return result([{ name: `${name}-bars${from}-${to}`, file: out }], changed, `Bars ${from}–${to} extracted: ${plural(kept, 'note')}${cutNote}`, warnings);
  }),
};

/** Events said once per track, not again for every repeat. */
const ONCE = new Set(['trackName', 'instrumentName', 'copyrightNotice', 'sequenceNumber', 'portPrefix', 'channelPrefix', 'smpteOffset']);

export const repeat: Operation = {
  id: 'repeat',
  name: 'Repeat',
  group: 'structure',
  description: 'Play the file N times in a row. Each repeat starts on the bar line after the previous one ends.',
  options: [{ key: 'times', label: 'Times in total', type: 'number', min: 1, max: 64, step: 1 }],
  defaults: { times: 2 },
  scoped: false,
  apply: perFile(({ name, file }, o) => {
    const times = Math.max(1, Math.round(num(o, 'times')));
    const len = barEnd(file);
    if (times === 1 || len === 0) return result([{ name, file: clone(file) }], 0, len ? 'Played once; nothing repeated' : 'The file is empty; nothing to repeat');
    const out = clone(file);
    for (const t of out.tracks) {
      const once = t.events.filter((e) => !ONCE.has(e.ev.type));
      for (let k = 1; k < times; k++) t.events.push(...once.map((e) => ({ tick: e.tick + k * len, ev: structuredClone(e.ev) })));
      t.events = t.events.map((e, i) => ({ e, i })).sort((a, b) => a.e.tick - b.e.tick || a.i - b.i).map((x) => x.e);
      t.end += (times - 1) * len;
    }
    return result([{ name, file: out }], times - 1, `Repeated ${times} times: ${plural(fileLength(out).bars, 'bar')}`);
  }),
};

export const join: Operation = {
  id: 'join',
  name: 'Join files one after another',
  group: 'structure',
  description: 'Play several files in a row (patterns into a song), in the order given. Each starts on the bar line after the previous one ends; tracks are matched by position.',
  options: [],
  defaults: {},
  scoped: false,
  multiInput: true,
  apply: (inputs) => {
    if (inputs.length < 2) return result(inputs.map((f) => ({ name: f.name, file: clone(f.file) })), 0, 'Nothing to join', inputs.length ? ['Joining needs at least two files.'] : []);
    const first = inputs[0];
    const ppq = ppqOf(first.file);
    const out: MidiFileModel = { format: inputs.some((f) => f.file.tracks.length > 1) ? 1 : 0, division: structuredClone(first.file.division), tracks: [], chunks: structuredClone(first.file.chunks) };
    let offset = 0;
    inputs.forEach((f, fi) => {
      const k = ppq / ppqOf(f.file);
      const src: MidiFileModel = { ...f.file, division: { ppq }, tracks: f.file.tracks.map((t) => ({ end: Math.round(t.end * k), events: t.events.map((e) => ({ tick: Math.round(e.tick * k), ev: e.ev })) })) };
      if (fi > 0) {
        // A file without its own tempo or meter plays at the defaults (120 BPM, 4/4), not at the previous file's.
        const own = (type: string) => src.tracks.some((t) => t.events.some((e) => e.tick === 0 && e.ev.type === type));
        const head: TEvent[] = [];
        if (!own('setTempo') && tempoAt(tempoMap(out), offset) !== 500000) head.push(tempoEvent(offset, 120));
        const m = meterMap(out).filter((x) => x.tick <= offset).at(-1)!;
        if (!own('timeSignature') && (m.num !== 4 || m.den !== 4)) head.push({ tick: offset, ev: { meta: true, type: 'timeSignature', numerator: 4, denominator: 4, metronome: 24, thirtyseconds: 8 } });
        out.tracks[0].events.push(...head);
      }
      src.tracks.forEach((t, ti) => {
        const dst = (out.tracks[ti] ??= { events: [], end: 0 });
        // One track has one name: a later file's names would rename it halfway through.
        for (const e of t.events) if (fi === 0 || e.ev.type !== 'trackName') dst.events.push({ tick: e.tick + offset, ev: structuredClone(e.ev) });
        dst.end = Math.max(dst.end, t.end + offset);
      });
      offset += barEnd(src);
    });
    const warnings = inputs.some((f) => ppqOf(f.file) !== ppq) ? ['Some files had another resolution; their timing was converted to the first file’s.'] : [];
    return result([{ name: `${first.name}-joined`, file: out }], inputs.length - 1, `${plural(inputs.length, 'file')} joined: ${plural(fileLength(out).bars, 'bar')}`, warnings);
  },
};

const portOf = (e: EventData) => (e.type === 'portPrefix' ? e.port : undefined);

export const splitPerPort: Operation = {
  id: 'splitPerPort',
  name: 'Split per port',
  group: 'structure',
  description: 'Make one file per MIDI port (set by port meta events), named like song-port2. Tracks without a port count as port 1; each file keeps the tempo track.',
  options: [],
  defaults: {},
  scoped: false,
  apply: perFile(({ name, file }) => {
    // Each channel event's port: the last port event before it in its track.
    const ports = file.tracks.map((t) => {
      let p = 0;
      return t.events.map((e) => (p = portOf(e.ev) ?? p));
    });
    const used = [...new Set(file.tracks.flatMap((t, ti) => t.events.flatMap((e, i) => (isChannelEvent(e.ev) ? [ports[ti][i]] : []))))].sort((a, b) => a - b);
    if (used.length < 2) return unsplit(name, file, used.length ? 'Everything is on one port; nothing to split' : 'No channel events; nothing to split');
    const outputs = used.map((p) => {
      const out = clone(file);
      out.tracks = file.tracks
        .map((t, ti) => ({ t, ti }))
        .filter(({ t, ti }) => ti === 0 || file.format === 0 || holdsTiming(t) || t.events.some((e, i) => isChannelEvent(e.ev) && ports[ti][i] === p))
        .map(({ t, ti }) => ({ end: t.end, events: structuredClone(t.events.filter((e, i) => !isChannelEvent(e.ev) || ports[ti][i] === p)) }));
      return { name: `${name}-port${p + 1}`, file: out };
    });
    return result(outputs, outputs.length, `Split into ${plural(outputs.length, 'file')} (port ${used.map((p) => p + 1).join(', ')})`);
  }),
};

export const splitPerDrumVoice: Operation = {
  id: 'splitPerDrumVoice',
  name: 'Split per drum voice',
  group: 'structure',
  description: 'Make one file per drum sound (for samplers), named after its drum name, like song-Closed Hi-Hat: General MIDI’s, or a device’s sound names. Only drum tracks are used.',
  options: [{ key: 'device', label: 'Names from', type: 'device', none: 'General MIDI drum names' }],
  defaults: { device: '' },
  scoped: false,
  apply: perFile(({ name, file }, o, _s, ctx) => {
    const p = o.device ? profileFor(ctx, String(o.device)) : null;
    const soundName = (n: number) => (p && noteName(p, n)) || gmDrumName(n);
    const label = (n: number) => (p ? (noteName(p, n) ? `${n} ${noteName(p, n)}` : `note ${n}`) : drumLabel(n));
    const drums = file.tracks.map(isDrumTrack);
    // Drum notes: channel 10 notes, or every note of a track named like a drum track that does not use channel 10.
    const drumCh = file.tracks.map((t, i) => (drums[i] ? (channelsOf(t).includes(9) ? [9] : channelsOf(t)) : []));
    const pitches = [...new Set(pairNotes(file).filter((n) => drumCh[n.track].includes(n.ch)).map((n) => n.pitch))].sort((a, b) => a - b);
    if (!pitches.length) return unsplit(name, file, 'No drum notes; nothing to split');
    const isNote = (e: EventData) => isNoteOn(e) || isNoteOff(e) || e.type === 'noteAftertouch';
    const outputs = pitches.map((p) => {
      const out = clone(file);
      out.tracks = file.tracks
        .map((t, ti) => ({ t, ti }))
        .filter(({ t, ti }) => ti === 0 || holdsTiming(t) || drumCh[ti].length)
        .map(({ t, ti }) => ({
          end: t.end,
          events: structuredClone(
            t.events.filter((e) => {
              if (!isChannelEvent(e.ev)) return true;
              if (!drumCh[ti].includes(e.ev.channel)) return false;
              return !isNote(e.ev) || (e.ev as { noteNumber: number }).noteNumber === p;
            }),
          ),
        }));
      return { name: `${name}-${safeName(soundName(p) ?? `note ${p}`)}`, file: out };
    });
    return result(uniqueNames(outputs), outputs.length, `Split into ${plural(outputs.length, 'drum voice')}: ${pitches.map(label).join(', ')}`);
  }),
};
