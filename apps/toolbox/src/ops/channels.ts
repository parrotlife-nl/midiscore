/** Channel and track operations (proposal §7, Channels and tracks). */
import { isChannelEvent, isEmptyTrack, isNoteOff, pairNotes } from '../notes';
import type { EventData, Operation } from '../types';
import { Editor, clone, inScope, num, perFile, plural, result } from './util';

export const changeChannel: Operation = {
  id: 'changeChannel',
  name: 'Change channel',
  group: 'channels',
  description: 'Move everything on one MIDI channel (notes, controllers, program changes, bends) to another.',
  options: [
    { key: 'from', label: 'From channel', type: 'number', min: 1, max: 16, step: 1 },
    { key: 'to', label: 'To channel', type: 'number', min: 1, max: 16, step: 1 },
  ],
  defaults: { from: 1, to: 2 },
  scoped: true,
  apply: perFile(({ name, file }, o, scope) => {
    const from = num(o, 'from') - 1;
    const to = num(o, 'to') - 1;
    const ed = new Editor(file);
    let changed = 0;
    if (from !== to) {
      // Notes follow their start, so a range never separates a note-on from its note-off.
      const decided = new Set<string>();
      for (const n of pairNotes(file)) {
        if (n.ch !== from) continue;
        const move = inScope(scope, n.track, n.start);
        for (const at of n.off ? [n.on, n.off] : [n.on]) {
          decided.add(`${at[0]}:${at[1]}`);
          if (move) (ed.at(at).ev as { channel: number }).channel = to;
        }
        if (move) changed++;
      }
      file.tracks.forEach((t, ti) =>
        t.events.forEach((e, i) => {
          if (!isChannelEvent(e.ev) || e.ev.channel !== from || decided.has(`${ti}:${i}`) || !inScope(scope, ti, e.tick)) return;
          (ed.at([ti, i]).ev as { channel: number }).channel = to;
          if (!isNoteOff(e.ev)) changed++;
        }),
      );
    }
    return result([{ name, file: ed.done() }], changed, changed ? `${plural(changed, 'event')} moved from channel ${from + 1} to ${to + 1}` : `Nothing on channel ${from + 1}`);
  }),
};

/** Event kinds for removing or keeping, with labels for the form. */
export const EVENT_KINDS: [value: string, label: string][] = [
  ['cc', 'Controllers (CC)'],
  ['pitchBend', 'Pitch bend'],
  ['aftertouch', 'Aftertouch'],
  ['programChange', 'Program changes'],
  ['sysex', 'SysEx'],
  ['meta', 'Meta events (names, markers, text…)'],
  ['tempo', 'Tempo changes'],
  ['meter', 'Time signatures'],
];

/**
 * Kind of an event for removeEvents. Notes have none: they are never removed here. "meta" is every meta event
 * except tempo and time signature, which have their own kinds so that removing meta never changes the timing.
 */
function kindOf(e: EventData): string | null {
  switch (e.type) {
    case 'noteOn':
    case 'noteOff':
      return null;
    case 'controller': return 'cc';
    case 'pitchBend': return 'pitchBend';
    case 'noteAftertouch':
    case 'channelAftertouch': return 'aftertouch';
    case 'programChange': return 'programChange';
    case 'sysEx':
    case 'endSysEx': return 'sysex';
    case 'setTempo': return 'tempo';
    case 'timeSignature': return 'meter';
    default: return 'meta';
  }
}

export const removeEvents: Operation = {
  id: 'removeEvents',
  name: 'Remove events by type',
  group: 'channels',
  description:
    'Remove the chosen kinds of events, or keep only them. Notes always stay; "Keep only" never removes tempo or time signatures.',
  options: [
    { key: 'mode', label: 'Mode', type: 'select', choices: [['remove', 'Remove these'], ['keep', 'Keep only these']] },
    { key: 'types', label: 'Events', type: 'eventTypes' },
  ],
  defaults: { mode: 'remove', types: ['sysex'] },
  scoped: true,
  apply: perFile(({ name, file }, o, scope) => {
    const types = new Set((o.types as string[] | undefined) ?? []);
    const keep = o.mode === 'keep';
    const goes = (k: string) => (keep ? !types.has(k) && k !== 'tempo' && k !== 'meter' : types.has(k));
    const out = clone(file);
    let removed = 0;
    out.tracks.forEach((t, ti) => {
      const n = t.events.length;
      t.events = t.events.filter((e) => {
        const k = kindOf(e.ev);
        if (!k || !goes(k)) return true;
        return !inScope(scope, ti, e.tick, isChannelEvent(e.ev) ? e.ev.channel : undefined);
      });
      removed += n - t.events.length;
    });
    return result([{ name, file: out }], removed, removed ? `${plural(removed, 'event')} removed` : 'No matching events');
  }),
};

export const removeEmptyTracks: Operation = {
  id: 'removeEmptyTracks',
  name: 'Remove empty tracks',
  group: 'channels',
  description: 'Remove tracks that hold nothing but a name. The first track of a type 1 file (tempo and meter) always stays.',
  options: [],
  defaults: {},
  scoped: false,
  apply: perFile(({ name, file }) => {
    const out = clone(file);
    out.tracks = file.tracks.filter((_, i) => !isEmptyTrack(file, i));
    if (!out.tracks.length) out.tracks = [clone(file).tracks[0]];
    const removed = file.tracks.length - out.tracks.length;
    if (removed && out.format === 0 && out.tracks.length > 1) out.format = 1;
    return result([{ name, file: out }], removed, removed ? `${plural(removed, 'empty track')} removed` : 'No empty tracks');
  }),
};

const CONDUCTOR = new Set(['setTempo', 'timeSignature', 'smpteOffset']);

export const moveTempoMap: Operation = {
  id: 'moveTempoMap',
  name: 'Move tempo to the first track',
  group: 'channels',
  description: 'Move tempo changes and time signatures from other tracks to the first track, where programs expect them.',
  options: [],
  defaults: {},
  scoped: false,
  apply: perFile(({ name, file }) => {
    const ed = new Editor(file);
    let moved = 0;
    if (file.format === 1)
      file.tracks.forEach((t, ti) => {
        if (ti === 0) return;
        t.events.forEach((e, i) => {
          if (!CONDUCTOR.has(e.ev.type)) return;
          ed.remove([ti, i]);
          ed.insert(0, structuredClone(e));
          moved++;
        });
      });
    return result([{ name, file: ed.done() }], moved, moved ? `${plural(moved, 'tempo or meter event')} moved to the first track` : 'Tempo is already in the first track');
  }),
};
