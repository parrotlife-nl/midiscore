/** Track names and order, and thinning dense controller data (proposal §7, Channels and tracks). */
import { channelsOf, trackName } from '../notes';
import type { MidiFileModel, Operation, Track } from '../types';
import { Editor, clone, inScope, num, perFile, plural, result, str } from './util';

/** Gives a track a name: changes its first track-name event, or adds one at the start. */
function setName(t: Track, text: string): boolean {
  const e = t.events.find((x) => x.ev.type === 'trackName');
  if (e && e.ev.type === 'trackName') {
    if (e.ev.text === text) return false;
    e.ev.text = text;
    return true;
  }
  t.events.unshift({ tick: 0, ev: { meta: true, type: 'trackName', text } });
  return true;
}

export const renameTracks: Operation = {
  id: 'renameTracks',
  name: 'Rename tracks',
  group: 'channels',
  description: 'Name tracks by number, or all at once from a pattern. In a pattern, {n} is the track number, {name} its current name, {ch} its first channel and {file} the file name.',
  options: [
    { key: 'mode', label: 'Rename', type: 'select', choices: [['list', 'By track number'], ['pattern', 'All from a pattern']] },
    { key: 'names', label: 'Names: number=name, e.g. 2=Bass; 3=Drums (separate with ; or new lines)', type: 'text' },
    { key: 'pattern', label: 'Pattern, e.g. {file} {name}', type: 'text' },
  ],
  defaults: { mode: 'list', names: '', pattern: '{file} {n}' },
  scoped: false,
  apply: perFile(({ name, file }, o) => {
    const out = clone(file);
    const warnings: string[] = [];
    let changed = 0;
    if (str(o, 'mode') === 'pattern') {
      out.tracks.forEach((t, i) => {
        if (i === 0 && file.format === 1 && !channelsOf(t).length) return; // the tempo track keeps its name
        const ch = channelsOf(t)[0];
        const text = str(o, 'pattern').replace(/\{n\}/g, String(i + 1)).replace(/\{name\}/g, trackName(t)).replace(/\{ch\}/g, ch === undefined ? '' : String(ch + 1)).replace(/\{file\}/g, name).trim();
        if (text && setName(t, text)) changed++;
      });
    } else
      for (const raw of str(o, 'names').split(/[;\n]+/)) {
        const s = raw.trim();
        if (!s) continue;
        const m = /^(\d+)\s*=\s*(.+)$/.exec(s);
        const i = m ? Number(m[1]) - 1 : -1;
        if (!m || i < 0 || i >= out.tracks.length) {
          warnings.push(`“${s}” was skipped: write a track number from 1 to ${out.tracks.length}, then = and the name.`);
          continue;
        }
        if (setName(out.tracks[i], m[2].trim())) changed++;
      }
    return result([{ name, file: out }], changed, changed ? `${plural(changed, 'track')} renamed` : 'No tracks renamed', warnings);
  }),
};

export const reorderTracks: Operation = {
  id: 'reorderTracks',
  name: 'Reorder tracks',
  group: 'channels',
  description: 'Put tracks in a new order. In a type 1 file the first track (tempo and meter) always stays first.',
  options: [{ key: 'order', label: 'New order: track numbers, e.g. 1, 4, 2, 3 (unlisted tracks follow in their order)', type: 'text' }],
  defaults: { order: '' },
  scoped: false,
  apply: perFile(({ name, file }, o) => {
    const warnings: string[] = [];
    const order: number[] = [];
    for (const raw of str(o, 'order').split(/[,;\s]+/)) {
      if (!raw) continue;
      const i = Number(raw) - 1;
      if (!Number.isInteger(i) || i < 0 || i >= file.tracks.length) warnings.push(`“${raw}” is not a track number (1–${file.tracks.length}) and was skipped.`);
      else if (!order.includes(i)) order.push(i);
    }
    for (let i = 0; i < file.tracks.length; i++) if (!order.includes(i)) order.push(i);
    if (file.format === 1 && order[0] !== 0) {
      order.splice(order.indexOf(0), 1);
      order.unshift(0);
      warnings.push('The first track holds tempo and meter, so it stays first.');
    }
    const moved = order.filter((t, i) => t !== i).length;
    const out: MidiFileModel = { ...clone(file), tracks: order.map((i) => structuredClone(file.tracks[i])) };
    return result([{ name, file: out }], moved, moved ? `${plural(moved, 'track')} moved` : 'Track order unchanged', warnings);
  }),
};

export const thinCc: Operation = {
  id: 'thinCc',
  name: 'Thin out controller data',
  group: 'channels',
  description: 'Keep at most one controller event per controller in each stretch of N ticks. The first and last of a run and every turn (top or bottom of a sweep) always stay.',
  options: [
    { key: 'ticks', label: 'At most one per', type: 'number', min: 1, max: 3840, step: 1, unit: 'ticks' },
    { key: 'bends', label: 'Also pitch bend and channel aftertouch', type: 'boolean' },
  ],
  defaults: { ticks: 30, bends: true },
  scoped: true,
  apply: perFile(({ name, file }, o, scope) => {
    const gap = num(o, 'ticks');
    const ed = new Editor(file);
    let removed = 0;
    file.tracks.forEach((t, ti) => {
      const runs = new Map<string, { i: number; tick: number; v: number }[]>();
      t.events.forEach((e, i) => {
        const ev = e.ev;
        let key: string | undefined;
        let v = 0;
        if (ev.type === 'controller') [key, v] = [`c${ev.channel}:${ev.controllerType}`, ev.value];
        else if (o.bends && ev.type === 'pitchBend') [key, v] = [`b${ev.channel}`, ev.value];
        else if (o.bends && ev.type === 'channelAftertouch') [key, v] = [`a${ev.channel}`, ev.amount];
        if (key === undefined || !inScope(scope, ti, e.tick, (ev as { channel: number }).channel)) return;
        if (!runs.has(key)) runs.set(key, []);
        runs.get(key)!.push({ i, tick: e.tick, v });
      });
      for (const run of runs.values()) {
        let kept = run[0]?.tick ?? 0;
        let dir = 0;
        for (let k = 1; k < run.length - 1; k++) {
          const step = Math.sign(run[k].v - run[k - 1].v);
          if (step) dir = step;
          const next = Math.sign(run[k + 1].v - run[k].v);
          if ((dir && next && next !== dir) || run[k].tick - kept >= gap) {
            kept = run[k].tick;
            continue;
          }
          ed.remove([ti, run[k].i]);
          removed++;
        }
      }
    });
    return result([{ name, file: ed.done() }], removed, removed ? `${plural(removed, 'controller event')} removed` : 'Controller data is not dense; nothing removed');
  }),
};
