/** Problems the inspector lists (proposal §6), each with the step that fixes it. */
import { channelsOf, duplicates, isEmptyTrack, overlapping, pairNotes } from '../notes';
import type { MidiFileModel, Problem } from '../types';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Verb agreeing with a count: "1 note plays", "2 notes play". */
const verb = (n: number, one: string, many: string) => (n === 1 ? one : many);

export function findProblems(file: MidiFileModel): Problem[] {
  const notes = pairNotes(file);
  const out: Problem[] = [];
  const stuck = notes.filter((n) => !n.off);
  if (stuck.length)
    out.push({
      id: 'stuck-notes',
      title: 'Stuck notes',
      detail: `${plural(stuck.length, 'note')} never ${verb(stuck.length, 'gets', 'get')} a note-off, so they would hang on a synth.`,
      count: stuck.length,
      fix: { op: 'fixStuckNotes' },
    });
  const ov = overlapping(notes);
  if (ov.length)
    out.push({
      id: 'overlapping-notes',
      title: 'Overlapping notes',
      detail: `${plural(ov.length, 'note')} ${verb(ov.length, 'starts', 'start')} again before the same note on the same channel has ended.`,
      count: ov.length,
      fix: { op: 'fixOverlaps' },
    });
  const dup = duplicates(notes).reduce((s, g) => s + g.length - 1, 0);
  if (dup)
    out.push({
      id: 'duplicate-notes',
      title: 'Duplicate notes',
      detail: `${plural(dup, 'note')} ${verb(dup, 'plays', 'play')} twice at the same moment on the same channel.`,
      count: dup,
      fix: { op: 'removeDuplicates' },
    });
  const empty = file.tracks.filter((_, i) => isEmptyTrack(file, i)).length;
  if (empty && file.tracks.length > 1)
    out.push({ id: 'empty-tracks', title: 'Empty tracks', detail: `${plural(empty, 'track')} ${verb(empty, 'holds', 'hold')} nothing but a name.`, count: empty, fix: { op: 'removeEmptyTracks' } });
  if (file.format !== 0) {
    const mixed = file.tracks.filter((t) => channelsOf(t).length > 1).length;
    if (mixed)
      out.push({
        id: 'mixed-channels',
        title: 'Mixed channels on one track',
        detail: `${plural(mixed, 'track')} ${verb(mixed, 'plays', 'play')} on more than one channel; most DAWs expect one channel per track.`,
        count: mixed,
        fix: { op: 'convertType', to: 1 },
      });
  }
  if (file.format === 1) {
    const misplaced = file.tracks.slice(1).reduce((s, t) => s + t.events.filter((e) => e.ev.type === 'setTempo').length, 0);
    if (misplaced)
      out.push({
        id: 'tempo-outside-first-track',
        title: 'Tempo changes outside the first track',
        detail: `${plural(misplaced, 'tempo change')} ${verb(misplaced, 'sits', 'sit')} on other tracks; some programs only read tempo from the first track.`,
        count: misplaced,
        fix: { op: 'moveTempoMap' },
      });
  }
  return out;
}
