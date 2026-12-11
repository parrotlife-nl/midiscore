/** The inspector's summary of a file (proposal §6): structure, tempo, meter, length, notes and key. */
import { detectKey, keyName } from '@miditools/core';
import { barOf, channelsOf, fileLength, isDrumTrack, isSmpte, meterMap, pairNotes, ppqOf, tempoMap, trackName } from '../notes';
import type { MidiFileModel, Summary } from '../types';

/** Fewer pitched notes than this give no reliable key. */
const KEY_MIN_NOTES = 8;

export function summarize(file: MidiFileModel, name: string): Summary {
  const ppq = ppqOf(file);
  const notes = pairNotes(file);
  const meters = meterMap(file);
  const tempos = tempoMap(file);
  const len = fileLength(file);
  const warnings: string[] = [];
  if (isSmpte(file)) warnings.push('This file counts time in SMPTE frames, not beats; bars and grids assume 480 ticks per quarter.');
  const tracks = file.tracks.map((t, index) => {
    const events: Record<string, number> = {};
    for (const { ev } of t.events) events[ev.type] = (events[ev.type] ?? 0) + 1;
    return { index, name: trackName(t), channels: channelsOf(t).map((c) => c + 1), notes: notes.filter((n) => n.track === index).length, events };
  });
  const drums = new Set(file.tracks.flatMap((t, i) => (isDrumTrack(t) ? [i] : [])));
  const pitched = notes.filter((n) => n.ch !== 9 && !drums.has(n.track));
  let key: string | undefined;
  if (pitched.length >= KEY_MIN_NOTES) {
    const hist = new Array<number>(12).fill(0);
    for (const n of pitched) hist[n.pitch % 12] += Math.max(1, n.end - n.start);
    key = keyName(detectKey(hist)[0]);
  }
  const sec = Math.round(len.seconds);
  return {
    name,
    format: file.format,
    ppq,
    tracks,
    tempos: tempos.map((t) => ({ tick: t.tick, bar: barOf(meters, ppq, t.tick), bpm: Math.round(t.bpm * 100) / 100 })),
    meters: meters.map((m) => ({ tick: m.tick, bar: barOf(meters, ppq, m.tick), meter: `${m.num}/${m.den}` })),
    lengthTicks: len.ticks,
    bars: len.bars,
    seconds: len.seconds,
    duration: `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`,
    notes: notes.length,
    tempo: Math.round(tempos[0].bpm * 100) / 100,
    ...(key ? { key } : {}),
    warnings,
  };
}
