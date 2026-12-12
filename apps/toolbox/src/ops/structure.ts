/** Structure operations: split, convert type and merge (proposal §7, Structure). */
import { channelsOf, isChannelEvent, ppqOf, trackEnd, trackName } from '../notes';
import type { MidiFileModel, NamedFile, Operation, TEvent, Track } from '../types';
import { clone, num, perFile, plural, result, safeName, uniqueNames } from './util';

const TIMING = new Set(['setTempo', 'timeSignature']);
const holdsTiming = (t: Track) => t.events.some((e) => TIMING.has(e.ev.type));

export const splitPerChannel: Operation = {
  id: 'splitPerChannel',
  name: 'Split per channel',
  group: 'structure',
  description: 'Make one file per MIDI channel, named like song-ch10. Each keeps the tempo and meter.',
  options: [],
  defaults: {},
  scoped: false,
  apply: perFile(({ name, file }) => {
    const chans = [...new Set(file.tracks.flatMap(channelsOf))].sort((a, b) => a - b);
    if (!chans.length) return result([{ name, file: clone(file) }], 0, 'No channels to split');
    const outputs = chans.map((ch) => {
      const out = clone(file);
      out.tracks = out.tracks
        .filter((t, i) => i === 0 || file.format === 0 || holdsTiming(t) || channelsOf(t).includes(ch))
        .map((t) => ({ ...t, events: t.events.filter((e) => !isChannelEvent(e.ev) || e.ev.channel === ch) }));
      return { name: `${name}-ch${ch + 1}`, file: out };
    });
    return result(outputs, outputs.length, `Split into ${plural(outputs.length, 'file')} (channel ${chans.map((c) => c + 1).join(', ')})`);
  }),
};

export const splitPerTrack: Operation = {
  id: 'splitPerTrack',
  name: 'Split per track',
  group: 'structure',
  description: 'Make one file per track that plays something, named after the track. Each keeps the first track (tempo and meter).',
  options: [],
  defaults: {},
  scoped: false,
  apply: perFile(({ name, file }) => {
    if (file.format === 0 || file.tracks.length < 2)
      return result([{ name, file: clone(file) }], 0, 'Only one track; nothing to split', file.format === 0 ? ['A type 0 file has one track: use Split per channel instead.'] : []);
    const conductor: Track = { ...file.tracks[0], events: file.tracks[0].events.filter((e) => !isChannelEvent(e.ev)) };
    const outputs: NamedFile[] = [];
    file.tracks.forEach((t, i) => {
      if (!channelsOf(t).length) return;
      const out: MidiFileModel = clone({ ...file, tracks: i === 0 ? [t] : [conductor, t] });
      outputs.push({ name: `${name}-${safeName(trackName(t) || String(i + 1))}`, file: out });
    });
    if (!outputs.length) return result([{ name, file: clone(file) }], 0, 'No tracks play anything; nothing to split');
    return result(uniqueNames(outputs), outputs.length, `Split into ${plural(outputs.length, 'file')}`);
  }),
};

export const extractTrack: Operation = {
  id: 'extractTrack',
  name: 'Extract a track',
  group: 'structure',
  description:
    'Keep one track, with the tempo and meter, as a file of its own: a drum part to send to a drum machine, a bass line to practise. Drums on another channel than 10 can be moved to channel 10, where drum machines and General MIDI expect them.',
  options: [
    { key: 'track', label: 'Track', type: 'number', min: 1, max: 999, step: 1 },
    { key: 'drums', label: 'Play it as drums (move it to channel 10)', type: 'boolean' },
  ],
  defaults: { track: 1, drums: false },
  scoped: false,
  apply: perFile(({ name, file }, o) => {
    const ti = num(o, 'track') - 1;
    const t = file.tracks[ti];
    if (!t) return result([{ name, file: clone(file) }], 0, 'No such track', [`The file has ${plural(file.tracks.length, 'track')}; there is no track ${ti + 1}.`]);
    // Tempo and meter wherever they are, so the part keeps its timing on its own.
    const timing = file.tracks.flatMap((x, i) => (i === ti ? [] : i === 0 ? x.events.filter((e) => !isChannelEvent(e.ev)) : x.events.filter((e) => TIMING.has(e.ev.type))));
    const conductor: Track = { events: timing.map((e, k) => ({ e, k })).sort((a, b) => a.e.tick - b.e.tick || a.k - b.k).map((x) => x.e), end: file.tracks[0].end };
    const part = structuredClone(t);
    let moved = 0;
    if (o.drums === true)
      for (const e of part.events)
        if (isChannelEvent(e.ev) && e.ev.channel !== 9) {
          (e.ev as { channel: number }).channel = 9;
          moved++;
        }
    const out: MidiFileModel = { ...clone({ ...file, tracks: [] }), format: 1, tracks: ti === 0 ? [part] : [structuredClone(conductor), part] };
    const label = trackName(t) || `track${ti + 1}`;
    return result([{ name: `${name}-${safeName(label)}`, file: out }], 1, `Track ${ti + 1} extracted${moved ? `, ${plural(moved, 'event')} moved to channel 10` : ''}`);
  }),
};

/** A track's events per channel; events without a channel go to `rest`. */
function byChannel(t: Track): { rest: TEvent[]; parts: Map<number, TEvent[]> } {
  const rest: TEvent[] = [];
  const parts = new Map<number, TEvent[]>();
  for (const e of t.events) {
    if (!isChannelEvent(e.ev)) rest.push(e);
    else if (parts.has(e.ev.channel)) parts.get(e.ev.channel)!.push(e);
    else parts.set(e.ev.channel, [e]);
  }
  return { rest, parts: new Map([...parts].sort((a, b) => a[0] - b[0])) };
}

const named = (text: string, events: TEvent[], end: number): Track => ({ events: [{ tick: 0, ev: { meta: true, type: 'trackName', text } }, ...events], end });

function toType0(file: MidiFileModel): { file: MidiFileModel; changed: number; summary: string; warnings: string[] } {
  if (file.format === 0 && file.tracks.length === 1) return { file: clone(file), changed: 0, summary: 'Already type 0', warnings: [] };
  let names = 0;
  const all = file.tracks.flatMap((t, ti) =>
    t.events.flatMap((e, i) => {
      // One track has one name: later tracks' names would rename it halfway through.
      if (ti > 0 && e.ev.type === 'trackName') {
        names++;
        return [];
      }
      return [{ e, ti, i }];
    }),
  );
  all.sort((a, b) => a.e.tick - b.e.tick || a.ti - b.ti || a.i - b.i);
  const end = Math.max(0, ...file.tracks.map(trackEnd));
  const out: MidiFileModel = clone({ format: 0, division: file.division, tracks: [{ events: all.map((x) => x.e), end }], chunks: file.chunks });
  const warnings = file.format === 2 ? ['A type 2 file holds separate patterns; merged into one track they play at the same time.'] : [];
  return { file: out, changed: file.tracks.length, summary: `${plural(file.tracks.length, 'track')} merged into one${names ? ` (${plural(names, 'track name')} dropped)` : ''}`, warnings };
}

function toType1(file: MidiFileModel): { file: MidiFileModel; changed: number; summary: string; warnings: string[] } {
  const src = clone(file);
  const warnings = file.format === 2 ? ['A type 2 file holds separate patterns; as type 1 its tracks play at the same time.'] : [];
  if (src.format === 0 || src.tracks.length === 1) {
    const t = src.tracks[0];
    const { rest, parts } = byChannel(t);
    const tracks: Track[] = [{ events: rest, end: t.end }, ...[...parts].map(([ch, evs]) => named(`Channel ${ch + 1}`, evs, t.end))];
    return { file: { format: 1, division: src.division, tracks, chunks: src.chunks }, changed: parts.size, summary: `Made type 1: a tempo track and ${plural(parts.size, 'channel track')}`, warnings };
  }
  // Type 1 already: split only tracks that play on several channels, in place, and gather tempo and meter in the
  // first track, so tracks that were fine stay exactly as they were.
  let split = 0;
  let moved = 0;
  const tracks: Track[] = [];
  const timing: TEvent[] = [];
  src.tracks.forEach((t, i) => {
    if (i > 0) {
      const n = t.events.length;
      timing.push(...t.events.filter((e) => TIMING.has(e.ev.type)));
      t.events = t.events.filter((e) => !TIMING.has(e.ev.type));
      moved += n - t.events.length;
    }
    const { rest, parts } = byChannel(t);
    if (parts.size < 2) return tracks.push(t);
    const main = [...parts].reduce((a, b) => (b[1].length > a[1].length ? b : a))[0];
    const base = trackName(t) || `Track ${i + 1}`;
    tracks.push({ events: [...rest, ...parts.get(main)!].sort((a, b) => a.tick - b.tick), end: t.end });
    for (const [ch, evs] of parts) if (ch !== main) tracks.push(named(`${base} ch ${ch + 1}`, evs, t.end));
    split += parts.size - 1;
  });
  if (timing.length) tracks[0].events = [...tracks[0].events, ...timing].map((e, k) => ({ e, k })).sort((a, b) => a.e.tick - b.e.tick || a.k - b.k).map((x) => x.e);
  const changed = split + moved + (file.format !== 1 ? 1 : 0);
  const parts = [split && `${plural(split, 'track')} added for mixed channels`, moved && `${plural(moved, 'tempo or meter event')} moved to the first track`].filter(Boolean);
  return { file: { format: 1, division: src.division, tracks, chunks: src.chunks }, changed, summary: changed ? parts.join(', ') || 'Made type 1' : 'Already type 1 with one channel per track', warnings };
}

export const convertType: Operation = {
  id: 'convertType',
  name: 'Convert type 0 / 1',
  group: 'structure',
  description: 'Type 0: everything on one track. Type 1: a tempo track plus one track per channel (mixed tracks are split).',
  options: [{ key: 'to', label: 'Make it', type: 'select', choices: [['0', 'Type 0 (one track)'], ['1', 'Type 1 (track per channel)']] }],
  defaults: { to: 1 },
  scoped: false,
  apply: perFile(({ name, file }, o) => {
    const r = num(o, 'to') === 0 ? toType0(file) : toType1(file);
    return result([{ name, file: r.file }], r.changed, r.summary, r.warnings);
  }),
};

export const merge: Operation = {
  id: 'merge',
  name: 'Merge files as tracks',
  group: 'structure',
  description: 'Put the tracks of several files into one type 1 file, timed to the first file’s resolution.',
  options: [{ key: 'tempo', label: 'Tempo and meter', type: 'select', choices: [['first', 'From the first file'], ['all', 'Keep every file’s']] }],
  defaults: { tempo: 'first' },
  scoped: false,
  multiInput: true,
  apply: (inputs, o) => {
    if (inputs.length < 2) return result(inputs.map((f) => ({ name: f.name, file: clone(f.file) })), 0, 'Nothing to merge', inputs.length ? ['Merging needs at least two files.'] : []);
    const [first, ...rest] = inputs;
    const out = clone(first.file);
    out.format = 1;
    const ppq = ppqOf(first.file);
    let added = 0;
    for (const f of rest) {
      const k = ppq / ppqOf(f.file);
      for (const t of clone(f.file).tracks) {
        const events = t.events.filter((e) => o.tempo === 'all' || !TIMING.has(e.ev.type)).map((e) => ({ ...e, tick: Math.round(e.tick * k) }));
        out.tracks.push({ events, end: Math.round(t.end * k) });
        added++;
      }
    }
    const warnings = rest.some((f) => ppqOf(f.file) !== ppq) ? ['Some files had another resolution; their timing was converted to the first file’s.'] : [];
    return result([{ name: `${first.name}-merged`, file: out }], added, `${plural(inputs.length, 'file')} merged: ${plural(out.tracks.length, 'track')}`, warnings);
  },
};
