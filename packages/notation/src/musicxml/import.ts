/**
 * MusicXML reader for the subset Score writes. Phase 3 grows this into the full importer with extras and an
 * import report (proposal §5.8); in phase 2 it backs the round-trip tests (§7.1). Uses the browser DOMParser.
 */
import { frac, modeFromMusicXml, spellingPitch, ticksToFrac } from '@miditools/core';
import {
  SCHEMA_VERSION,
  newId,
  type ClefName,
  type Event,
  type MeasureInfo,
  type Note,
  type Part,
  type ScoreModel,
  type StaffMeasure,
  type Mark,
} from '../model/score';
import { KIND_XML, TYPE_NAME } from './export';

const BASE: Record<string, number> = Object.fromEntries(Object.entries(TYPE_NAME).map(([k, v]) => [v, Number(k)]));
const kids = (el: Element, name: string) => Array.from(el.children).filter((c) => c.localName === name);
const kid = (el: Element | undefined | null, name: string) => (el ? kids(el, name)[0] : undefined);
const txt = (el: Element | undefined | null, name: string) => kid(el, name)?.textContent?.trim();

function clefFrom(el: Element): ClefName {
  const sign = txt(el, 'sign');
  const oct = Number(txt(el, 'clef-octave-change') ?? 0);
  if (sign === 'percussion') return 'perc';
  if (sign === 'F') return oct < 0 ? 'bass8vb' : 'bass';
  return oct > 0 ? 'treble8va' : oct < 0 ? 'treble8vb' : 'treble';
}

export function importMusicXml(xml: string): ScoreModel {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const root = doc.documentElement;
  if (root.localName !== 'score-partwise') throw new Error('Only partwise MusicXML is supported');
  const title = root.querySelector('work-title')?.textContent ?? 'Untitled';
  const composer = root.querySelector('creator[type="composer"]')?.textContent ?? undefined;
  const partInfo = new Map<string, { name: string; abbr: string; channel?: number; unpitched: Map<string, number> }>();
  for (const sp of Array.from(root.querySelectorAll('part-list > score-part'))) {
    const id = sp.getAttribute('id')!;
    const unpitched = new Map<string, number>();
    let channel: number | undefined;
    for (const mi of kids(sp, 'midi-instrument')) {
      const ch = txt(mi, 'midi-channel');
      if (ch) channel = Number(ch) - 1;
      const up = txt(mi, 'midi-unpitched');
      if (up) unpitched.set(mi.getAttribute('id')!, Number(up) - 1);
    }
    partInfo.set(id, { name: txt(sp, 'part-name') ?? id, abbr: txt(sp, 'part-abbreviation') ?? '', channel, unpitched });
  }
  const measures: MeasureInfo[] = [];
  const parts: Part[] = [];
  const harmony: ScoreModel['harmony'] = [];
  let swing: number | undefined;
  let divisions = 480;
  const xmlParts = kids(root, 'part');
  xmlParts.forEach((xp, pi) => {
    const info = partInfo.get(xp.getAttribute('id')!)!;
    // One list of clefs and bars per staff; a part with <staves>2</staves> is a grand staff.
    const clefs: Part['staves'][0]['clefs'][] = [[]];
    const sms: StaffMeasure[][] = [[]];
    const staffOf = (el: Element | null, attr?: string) => Math.max(0, Number((attr ? el?.getAttribute(attr) : txt(el, 'staff')) ?? 1) - 1);
    const smAt = (k: number, mi: number) => {
      for (let i = sms.length; i <= k; i++) (sms[i] = []), (clefs[i] = []);
      return (sms[k][mi] ??= { voices: [{ events: [] }] });
    };
    let drum = false;
    const slurOpen = new Map<string, string>();
    let pendingWedge: { k: number; mi: number; at: number; form: 'cres' | 'dim' } | null = null;
    let meter = { count: 4, unit: 4 };
    kids(xp, 'measure').forEach((xm, mi) => {
      if (pi === 0) measures[mi] = { meter };
      smAt(0, mi);
      let pos = 0;
      let last: Event | null = null;
      for (const el of Array.from(xm.children)) {
        switch (el.localName) {
          case 'attributes': {
            const d = txt(el, 'divisions');
            if (d) divisions = Number(d);
            const key = kid(el, 'key');
            if (key && pi === 0) measures[mi].key = { fifths: Number(txt(key, 'fifths') ?? 0), mode: modeFromMusicXml(txt(key, 'mode') ?? 'major') ?? 'major' };
            const time = kid(el, 'time');
            if (time) {
              meter = { count: Number(txt(time, 'beats')), unit: Number(txt(time, 'beat-type')) };
              if (pi === 0) measures[mi].meter = meter;
            }
            const staves = Number(txt(el, 'staves') ?? 1);
            for (let k = 0; k < staves; k++) smAt(k, mi);
            for (const clef of kids(el, 'clef')) {
              const c = clefFrom(clef);
              if (c === 'perc') drum = true;
              const k = staffOf(clef, 'number');
              smAt(k, mi);
              clefs[k].push({ measure: mi, at: ticksToFrac(pos), clef: c });
            }
            break;
          }
          case 'direction': {
            const off = Number(txt(el, 'offset') ?? 0) * (480 / divisions);
            const at = ticksToFrac(pos + off);
            const dt = kid(el, 'direction-type');
            const snd = kid(el, 'sound');
            if (snd?.getAttribute('tempo') && pi === 0) measures[mi].tempo = Number(snd.getAttribute('tempo'));
            const words = txt(dt, 'words');
            if (words && /^Swing (\d+)%$/.test(words)) swing = Number(/(\d+)/.exec(words)![1]) / 100;
            const sm = smAt(staffOf(el), mi);
            const dyn = kid(dt, 'dynamics');
            if (dyn?.children[0]) (sm.dynamics ??= []).push({ at, mark: dyn.children[0].localName });
            const wedge = kid(dt, 'wedge');
            if (wedge) {
              const type = wedge.getAttribute('type');
              if (type === 'stop' && pendingWedge) {
                (smAt(pendingWedge.k, pendingWedge.mi).hairpins ??= []).push({ at: ticksToFrac(pendingWedge.at), form: pendingWedge.form, endMeasure: mi, endAt: at });
                pendingWedge = null;
              } else if (type === 'crescendo' || type === 'diminuendo') pendingWedge = { k: staffOf(el), mi, at: pos + off, form: type === 'crescendo' ? 'cres' : 'dim' };
            }
            break;
          }
          case 'harmony': {
            const off = Number(txt(el, 'offset') ?? 0) * (480 / divisions);
            const kindEl = kid(el, 'kind');
            const kindXml = kindEl?.textContent?.trim() ?? 'major';
            const text = kindEl?.getAttribute('text') ?? undefined;
            const kind = Object.entries(KIND_XML).find(([, v]) => v.kind === kindXml && (v.text ?? undefined) === text)?.[0] ?? 'maj';
            const r = kid(el, 'root');
            const b = kid(el, 'bass');
            harmony.push({
              measure: mi,
              at: ticksToFrac(pos + off),
              symbol: {
                root: { step: txt(r, 'root-step') ?? 'C', alter: Number(txt(r, 'root-alter') ?? 0), octave: 3 },
                kind,
                bass: b ? { step: txt(b, 'bass-step') ?? 'C', alter: Number(txt(b, 'bass-alter') ?? 0), octave: 2 } : undefined,
              },
            });
            break;
          }
          case 'backup':
            pos -= Number(txt(el, 'duration')) * (480 / divisions);
            break;
          case 'forward':
            pos += Number(txt(el, 'duration')) * (480 / divisions);
            break;
          case 'note': {
            const isChord = !!kid(el, 'chord');
            const dur = Number(txt(el, 'duration') ?? 0) * (480 / divisions);
            if (isChord && last && last.kind === 'note') {
              last.notes.push(readNote(el, info.unpitched, drum));
              break;
            }
            const restEl = kid(el, 'rest');
            const tm = kid(el, 'time-modification');
            const ev = {
              id: newId(restEl ? 'r' : 'n'),
              at: ticksToFrac(pos),
              dur: {
                base: BASE[txt(el, 'type') ?? ''] ?? 1,
                dots: kids(el, 'dot').length,
                tuplet: tm ? { actual: Number(txt(tm, 'actual-notes')), normal: Number(txt(tm, 'normal-notes')), group: '' } : undefined,
              },
              marks: [] as Mark[],
            };
            if (!ev.dur.tuplet) delete ev.dur.tuplet;
            const nots = kid(el, 'notations');
            const arts = kid(nots, 'articulations');
            if (arts) for (const a of Array.from(arts.children)) ev.marks.push(a.localName === 'accent' ? 'accent' : a.localName === 'staccato' ? 'staccato' : 'tenuto');
            if (kid(kid(nots, 'technical'), 'open')) ev.marks.push('open');
            let e: Event;
            if (restEl) e = { ...ev, kind: 'rest', measureRest: restEl.getAttribute('measure') === 'yes' || undefined };
            else e = { ...ev, kind: 'note', notes: [readNote(el, info.unpitched, drum)] };
            if (e.kind === 'rest' && !e.measureRest) delete e.measureRest;
            if (e.kind === 'rest' && e.measureRest) e.dur = { base: 1, dots: 0 };
            for (const s of kids(nots ?? el, 'slur')) {
              const num = s.getAttribute('number') ?? '1';
              if (s.getAttribute('type') === 'start') {
                const id = newId('s');
                slurOpen.set(num, id);
                (e.slurs ??= []).push(`s:${id}`);
              } else if (slurOpen.has(num)) {
                (e.slurs ??= []).push(`e:${slurOpen.get(num)}`);
                slurOpen.delete(num);
              }
            }
            smAt(staffOf(el), mi).voices[0].events.push(e);
            last = e;
            pos += dur;
            break;
          }
        }
      }
    });
    // A staff without a note in some bar gets a bar rest there.
    const nBars = Math.max(...sms.map((l) => l.length));
    for (let k = 0; k < sms.length; k++) {
      for (let mi = 0; mi < nBars; mi++) {
        const sm = smAt(k, mi);
        if (!sm.voices[0].events.length) sm.voices[0].events.push({ id: newId('r'), kind: 'rest', at: frac(0), dur: { base: 1, dots: 0 }, marks: [], measureRest: true });
      }
    }
    // tuplet groups and beams from the reading order
    sms.forEach((list, k) =>
      list.forEach((sm, mi) => {
        let g = 0;
        const evs = sm.voices[0].events;
        evs.forEach((e, i) => {
          if (e.dur.tuplet) {
            if (!evs[i - 1]?.dur.tuplet) g++;
            e.dur.tuplet.group = `x${k ? `${k}-` : ''}${mi}-${g}`;
          }
        });
      }),
    );
    parts.push({
      id: xp.getAttribute('id')!,
      name: info.name,
      abbr: info.abbr,
      channel: info.channel,
      drum,
      staves: sms.map((measures, k) => ({
        id: `${xp.getAttribute('id')}s${k + 1}`,
        clefs: clefs[k].length ? clefs[k] : [{ measure: 0, at: frac(0), clef: k ? 'bass' : 'treble' }],
        measures,
      })),
    });
  });
  // beams: re-read beam begin/end per part
  xmlParts.forEach((xp, pi) => {
    kids(xp, 'measure').forEach((xm, mi) => {
      const staves = parts[pi].staves;
      const state = staves.map(() => ({ ei: -1, group: 0, open: false }));
      for (const el of kids(xm, 'note')) {
        if (kid(el, 'chord')) continue;
        const k = Math.min(staves.length - 1, Math.max(0, Number(txt(el, 'staff') ?? 1) - 1));
        const st = state[k];
        st.ei++;
        const b = kids(el, 'beam').find((x) => x.getAttribute('number') === '1')?.textContent;
        if (b === 'begin') {
          st.open = true;
          st.group++;
        }
        const ev = staves[k].measures[mi].voices[0].events[st.ei];
        if (st.open && ev) ev.beam = `${staves[k].id}b${mi}g${st.group}`;
        if (b === 'end') st.open = false;
      }
    });
  });
  if (measures.length) measures[measures.length - 1].barline = 'end';
  return {
    schemaVersion: SCHEMA_VERSION,
    meta: { title, composer, pageSize: 'A4', chordStyle: 'standard', swing },
    measures,
    parts,
    harmony,
  };
}

function readNote(el: Element, unpitched: Map<string, number>, drum: boolean): Note {
  const ties = kids(el, 'tie').map((t) => t.getAttribute('type'));
  const head = kid(el, 'notehead');
  const n: Note = { id: newId('m'), pitch: 60, vel: 80, spelling: { step: 'C', alter: 0, octave: 4 } };
  const p = kid(el, 'pitch');
  const u = kid(el, 'unpitched');
  if (p) {
    n.spelling = { step: txt(p, 'step') ?? 'C', alter: Number(txt(p, 'alter') ?? 0), octave: Number(txt(p, 'octave') ?? 4) };
    n.pitch = spellingPitch(n.spelling);
  } else if (u) {
    n.spelling = { step: txt(u, 'display-step') ?? 'C', alter: 0, octave: Number(txt(u, 'display-octave') ?? 4) };
    const inst = kid(el, 'instrument')?.getAttribute('id');
    n.pitch = (inst ? unpitched.get(inst) : undefined) ?? spellingPitch(n.spelling);
  }
  if (ties.includes('start')) n.tieToNext = true;
  if (head?.textContent === 'x') n.head = 'x';
  else if (drum) n.head = 'normal';
  if (head?.getAttribute('parentheses') === 'yes') n.ghost = true;
  const vel = el.getAttribute('dynamics');
  if (vel) n.vel = Math.round((Number(vel) * 90) / 100);
  return n;
}
