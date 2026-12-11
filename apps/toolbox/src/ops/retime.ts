/** Moving and stretching time: shift, trim, bars in and out, tempo map, time scale, meter and resolution (proposal §7, Timing). */
import { barTick, fileLength, isChannelEvent, isSmpte, meterAt, meterMap, pairNotes, ppqOf, tempoMap, ticksToSeconds } from '../notes';
import type { MidiFileModel, Operation, TEvent } from '../types';
import { headIndex, tempoEvent } from './timing';
import { Editor, clone, inScope, noteInScope, num, perFile, plural, result, sliceFile, str } from './util';

const smpteWarning = 'This file counts time in SMPTE frames, not beats, so it was left as it was.';

/**
 * Every tick through a non-decreasing map, with track ends. Notes keep at least one tick, so none disappears.
 * Returns how many events moved and how many landed between ticks (and were rounded to the nearest).
 */
function mapTicks(file: MidiFileModel, f: (tick: number) => number): { file: MidiFileModel; moved: number; rounded: number } {
  const out = clone(file);
  let moved = 0;
  let rounded = 0;
  const to = (t: number) => {
    const x = f(t);
    const r = Math.round(x);
    if (Math.abs(x - r) > 1e-6) rounded++;
    if (r !== t) moved++;
    return r;
  };
  out.tracks.forEach((t) => {
    for (const e of t.events) e.tick = to(e.tick);
    t.end = Math.round(f(t.end));
  });
  for (const n of pairNotes(out)) {
    if (!n.off || n.end > n.start || file.tracks[n.track].events[n.off[1]].tick <= file.tracks[n.track].events[n.on[1]].tick) continue;
    out.tracks[n.track].events[n.off[1]].tick = n.start + 1;
  }
  for (const t of out.tracks) t.events = t.events.map((e, i) => ({ e, i })).sort((a, b) => a.e.tick - b.e.tick || a.i - b.i).map((x) => x.e);
  return { file: out, moved, rounded };
}

export const shift: Operation = {
  id: 'shift',
  name: 'Shift',
  group: 'timing',
  description: 'Move notes and controller events earlier or later. Tempo, meter and markers stay where they are.',
  options: [
    { key: 'amount', label: 'Move by', type: 'number', min: -1000, max: 1000 },
    { key: 'unit', label: 'Unit', type: 'select', choices: [['beats', 'beats'], ['ticks', 'ticks']] },
  ],
  defaults: { amount: 0, unit: 'beats' },
  scoped: true,
  apply: perFile(({ name, file }, o, scope) => {
    const d = Math.round(num(o, 'amount') * (str(o, 'unit') === 'beats' ? ppqOf(file) : 1));
    const ed = new Editor(file);
    let moved = 0;
    let dropped = 0;
    let clamped = 0;
    if (d !== 0) {
      const paired = new Set<string>();
      for (const n of pairNotes(file)) {
        for (const at of n.off ? [n.on, n.off] : [n.on]) paired.add(at.join(':'));
        if (!noteInScope(scope, n)) continue;
        if (n.off && n.end + d <= 0) {
          ed.remove(n.on);
          ed.remove(n.off);
          dropped++;
          continue;
        }
        if (n.start + d < 0) clamped++;
        ed.setTick(n.on, n.start + d);
        if (n.off) ed.setTick(n.off, n.end + d);
        moved++;
      }
      file.tracks.forEach((t, ti) =>
        t.events.forEach((e, i) => {
          if (paired.has(`${ti}:${i}`) || ('meta' in e.ev && e.ev.meta)) return;
          if (!inScope(scope, ti, e.tick, isChannelEvent(e.ev) ? e.ev.channel : undefined)) return;
          ed.setTick([ti, i], e.tick + d);
        }),
      );
      if (d > 0) for (const t of ed.file.tracks) t.end += d;
    }
    const warnings = [
      clamped && `${plural(clamped, 'note')} reached the start of the file and ${clamped === 1 ? 'starts' : 'start'} at 0.`,
      dropped && `${plural(dropped, 'note')} moved before the start of the file and ${dropped === 1 ? 'was' : 'were'} dropped.`,
    ].filter((w): w is string => !!w);
    const by = `${Math.abs(num(o, 'amount'))} ${str(o, 'unit')} ${d > 0 ? 'later' : 'earlier'}`;
    return result([{ name, file: ed.done() }], moved + dropped, moved ? `${plural(moved, 'note')} moved ${by}` : 'No notes moved', warnings);
  }),
};

export const trim: Operation = {
  id: 'trim',
  name: 'Trim the start',
  group: 'timing',
  description: 'Remove the silence before the first note. Tempo, meter, names and sounds (program, controllers, bend, channel pressure) set before it stay at the start; markers, lyrics and text before it are left out and counted.',
  options: [{ key: 'to', label: 'Start at', type: 'select', choices: [['note', 'The first note'], ['bar', 'The bar line before the first note']] }],
  defaults: { to: 'note' },
  scoped: false,
  apply: perFile(({ name, file }, o) => {
    const notes = pairNotes(file);
    const first = notes.length ? Math.min(...notes.map((n) => n.start)) : 0;
    const meters = meterMap(file);
    const ppq = ppqOf(file);
    let d = first;
    if (str(o, 'to') === 'bar') {
      let b = 0;
      while (barTick(meters, ppq, b + 1) <= first) b++;
      d = barTick(meters, ppq, b);
    }
    if (d <= 0) return result([{ name, file: clone(file) }], 0, notes.length ? 'No silence at the start' : 'No notes; nothing to trim');
    const beats = Math.round((d / ppq) * 100) / 100;
    const { file: out, leftOut } = sliceFile(file, d, Infinity, false);
    return result([{ name, file: out }], notes.length, `${plural(beats, 'beat')} of silence removed from the start`, leftOut ? [leftOut] : []);
  }),
};

/** Tick of a bar (1-based) and the length of the bars there, in the meter that holds just before it. */
function barSpan(file: MidiFileModel, bar: number, bars: number): { pos: number; len: number } {
  const meters = meterMap(file);
  const ppq = ppqOf(file);
  const pos = barTick(meters, ppq, bar - 1);
  const m = meterAt(meters, Math.max(0, pos - 1));
  return { pos, len: Math.round(((m.num * ppq * 4) / m.den) * bars) };
}

const barOptions = [
  { key: 'bar', label: 'At bar', type: 'number', min: 1, max: 9999, step: 1 },
  { key: 'bars', label: 'Bars', type: 'number', min: 1, max: 999, step: 1 },
] as const;

export const insertSilence: Operation = {
  id: 'insertSilence',
  name: 'Insert empty bars',
  group: 'timing',
  description: 'Insert silent bars at a bar line; everything from there on moves later. Notes already sounding there end where they did. At the bar right after the end the bars are added there; further on nothing is inserted.',
  options: [...barOptions],
  defaults: { bar: 1, bars: 1 },
  scoped: false,
  apply: perFile(({ name, file }, o) => {
    if (isSmpte(file)) return result([{ name, file: clone(file) }], 0, 'Nothing changed', [smpteWarning]);
    const { pos, len } = barSpan(file, num(o, 'bar'), num(o, 'bars'));
    // Right after the last bar the silence is appended; further on there is nothing to move.
    if (pos > barEnd(file)) return result([{ name, file: clone(file) }], 0, `Nothing inserted: bar ${num(o, 'bar')} is after the end`);
    const ed = new Editor(file);
    const stay = new Set<string>();
    for (const n of pairNotes(file)) if (n.off && n.start < pos) stay.add(n.off.join(':'));
    let moved = 0;
    const append = pos >= fileLength(file).ticks;
    file.tracks.forEach((t, ti) => {
      t.events.forEach((e, i) => {
        if (e.tick < pos || stay.has(`${ti}:${i}`)) return;
        // At the very start, set-up events (names, tempo, sounds) stay before the new bars.
        if (pos === 0 && e.tick === 0 && !(e.ev.type === 'noteOn' || e.ev.type === 'noteOff')) return;
        ed.setTick([ti, i], e.tick + len);
        moved++;
      });
      if (append) ed.file.tracks[ti].end = pos + len;
      else if (t.end >= pos) ed.file.tracks[ti].end = t.end + len;
    });
    const what = append ? 'added at the end' : `(${plural(moved, 'event')} moved)`;
    return result([{ name, file: ed.done() }], append ? 1 : moved, `${plural(num(o, 'bars'), 'empty bar')} inserted at bar ${num(o, 'bar')} ${what}`);
  }),
};

export const removeSilence: Operation = {
  id: 'removeSilence',
  name: 'Remove bars',
  group: 'timing',
  description: 'Cut bars out at a bar line (to remove silence); everything after moves earlier. Notes starting inside are removed and listed.',
  options: [...barOptions],
  defaults: { bar: 1, bars: 1 },
  scoped: false,
  apply: perFile(({ name, file }, o) => {
    if (isSmpte(file)) return result([{ name, file: clone(file) }], 0, 'Nothing changed', [smpteWarning]);
    const { pos, len } = barSpan(file, num(o, 'bar'), num(o, 'bars'));
    const cutEnd = pos + len;
    const ed = new Editor(file);
    const handled = new Set<string>();
    let removed = 0;
    let moved = 0;
    const move = (at: [number, number], tick: number) => {
      const t = tick >= cutEnd ? tick - len : tick >= pos ? pos : tick;
      if (t !== tick) moved++;
      ed.setTick(at, t);
    };
    for (const n of pairNotes(file)) {
      for (const at of n.off ? [n.on, n.off] : [n.on]) handled.add(at.join(':'));
      if (n.start >= pos && n.start < cutEnd) {
        ed.remove(n.on);
        if (n.off) ed.remove(n.off);
        removed++;
        continue;
      }
      move(n.on, n.start);
      if (n.off) move(n.off, n.end);
    }
    file.tracks.forEach((t, ti) => {
      // Controllers, tempo and meter inside the cut still count: they land on the cut, in order.
      t.events.forEach((e, i) => { if (!handled.has(`${ti}:${i}`)) move([ti, i], e.tick); });
      ed.file.tracks[ti].end = t.end >= cutEnd ? t.end - len : Math.min(t.end, pos);
    });
    const warnings = removed ? [`${plural(removed, 'note')} started inside the removed bars and ${removed === 1 ? 'was' : 'were'} removed.`] : [];
    return result([{ name, file: ed.done() }], moved + removed, `${plural(num(o, 'bars'), 'bar')} removed at bar ${num(o, 'bar')} (${plural(moved, 'event')} moved)`, warnings);
  }),
};

export const flattenTempo: Operation = {
  id: 'flattenTempo',
  name: 'Flatten the tempo map',
  group: 'timing',
  description: 'One constant tempo, with every event moved so it still plays at the same moment: the real-time feel stays, the beat grid changes.',
  options: [{ key: 'bpm', label: 'Tempo', type: 'number', min: 20, max: 300, step: 0.1, unit: 'BPM' }],
  defaults: { bpm: 120 },
  scoped: false,
  apply: perFile(({ name, file }, o) => {
    if (isSmpte(file)) return result([{ name, file: clone(file) }], 0, 'Nothing changed', [smpteWarning]);
    const bpm = num(o, 'bpm');
    const ppq = ppqOf(file);
    const tempos = tempoMap(file);
    const r = mapTicks(file, (t) => (ticksToSeconds(file, t, tempos) * bpm * ppq) / 60);
    let removed = 0;
    for (const t of r.file.tracks) {
      const n = t.events.length;
      t.events = t.events.filter((e) => e.ev.type !== 'setTempo');
      removed += n - t.events.length;
    }
    r.file.tracks[0].events.splice(headIndex(r.file), 0, tempoEvent(0, bpm));
    const meterLater = file.tracks.some((t) => t.events.some((e) => e.ev.type === 'timeSignature' && e.tick > 0));
    const warnings = meterLater ? ['Time signature changes moved with the music, so they may no longer fall on a bar line.'] : [];
    const same = !r.moved && removed === 1 && tempos.length === 1 && tempos[0].usPerBeat === Math.round(60e6 / bpm);
    return result([{ name, file: r.file }], same ? 0 : r.moved + removed, same ? `Tempo was already a constant ${bpm} BPM` : `Tempo flattened to ${bpm} BPM: ${plural(r.moved, 'event')} retimed, ${plural(removed, 'tempo change')} replaced`, warnings);
  }),
};

export const timeScale: Operation = {
  id: 'timeScale',
  name: 'Double or half time',
  group: 'timing',
  description: 'Stretch or squeeze everything in beats (tempo values stay): half time makes every note twice as long, double time half as long.',
  options: [{ key: 'factor', label: 'Make it', type: 'select', choices: [['2', 'Half time (twice as long)'], ['0.5', 'Double time (half as long)']] }],
  defaults: { factor: '2' },
  scoped: false,
  apply: perFile(({ name, file }, o) => {
    const k = num(o, 'factor');
    const r = mapTicks(file, (t) => t * k);
    const warnings = r.rounded ? [`${plural(r.rounded, 'event')} fell between ticks and ${r.rounded === 1 ? 'was' : 'were'} rounded to the nearest tick.`] : [];
    return result([{ name, file: r.file }], r.moved, `${k > 1 ? 'Half' : 'Double'} time: ${plural(r.moved, 'event')} moved`, warnings);
  }),
};

export const setMeter: Operation = {
  id: 'setMeter',
  name: 'Set meter',
  group: 'timing',
  description: 'Set the time signature from a bar on (bar 1: the whole file). Later time signature changes are replaced; notes keep their ticks.',
  options: [
    { key: 'num', label: 'Beats per bar', type: 'number', min: 1, max: 32, step: 1 },
    { key: 'den', label: 'Beat', type: 'select', choices: ['1', '2', '4', '8', '16', '32'].map((d) => [d, `1/${d}`] as [string, string]) },
    { key: 'bar', label: 'From bar', type: 'number', min: 1, max: 9999, step: 1 },
  ],
  defaults: { num: 4, den: '4', bar: 1 },
  scoped: false,
  apply: perFile(({ name, file }, o) => {
    const n = num(o, 'num');
    const d = num(o, 'den');
    const pos = barTick(meterMap(file), ppqOf(file), num(o, 'bar') - 1);
    const out = clone(file);
    const old: { tick: number; num: number; den: number }[] = [];
    for (const t of out.tracks)
      t.events = t.events.filter((e) => {
        if (e.ev.type !== 'timeSignature' || e.tick < pos) return true;
        old.push({ tick: e.tick, num: e.ev.numerator, den: e.ev.denominator });
        return false;
      });
    const ev: TEvent = { tick: pos, ev: { meta: true, type: 'timeSignature', numerator: n, denominator: d, metronome: Math.max(1, Math.round(96 / d)), thirtyseconds: 8 } };
    const evs = out.tracks[0].events;
    const at = pos === 0 ? headIndex(out) : evs.findIndex((e) => e.tick > pos);
    evs.splice(at < 0 ? evs.length : at, 0, ev);
    const same = old.length === 1 && old[0].tick === pos && old[0].num === n && old[0].den === d;
    const replaced = old.length > 1 ? ` (${plural(old.length, 'time signature')} replaced)` : '';
    return result([{ name, file: out }], same ? 0 : 1, same ? `Meter was already ${n}/${d}` : `Meter set to ${n}/${d} from bar ${num(o, 'bar')}${replaced}`);
  }),
};

export const changePpq: Operation = {
  id: 'changePpq',
  name: 'Change resolution (PPQ)',
  group: 'timing',
  description: 'Change the ticks per quarter note; every event is rescaled and rounded to the nearest tick (notes keep at least one tick).',
  options: [{ key: 'ppq', label: 'Ticks per quarter', type: 'number', min: 24, max: 15360, step: 1, unit: 'PPQ' }],
  defaults: { ppq: 960 },
  scoped: false,
  apply: perFile(({ name, file }, o) => {
    if (isSmpte(file)) return result([{ name, file: clone(file) }], 0, 'Nothing changed', [smpteWarning]);
    const from = ppqOf(file);
    const to = Math.round(num(o, 'ppq'));
    if (from === to) return result([{ name, file: clone(file) }], 0, `Resolution is already ${to} PPQ`);
    const r = mapTicks(file, (t) => (t * to) / from);
    r.file.division = { ppq: to };
    const warnings = r.rounded ? [`${plural(r.rounded, 'event')} fell between ticks at ${to} PPQ and ${r.rounded === 1 ? 'was' : 'were'} rounded to the nearest tick.`] : [];
    return result([{ name, file: r.file }], r.moved + 1, `Resolution changed from ${from} to ${to} PPQ`, warnings);
  }),
};

/** Length of a file in whole bars, as a tick: where something joined after it starts. */
export function barEnd(file: MidiFileModel): number {
  return barTick(meterMap(file), ppqOf(file), fileLength(file).bars);
}
