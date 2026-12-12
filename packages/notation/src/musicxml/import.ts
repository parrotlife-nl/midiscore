/**
 * MusicXML reader (proposal §5.8). It reads what Score writes, keeps elements Score does not edit but can write back
 * in place (lyrics, barlines other than the final one) as extras, and reports everything it leaves out, so a file
 * from another editor opens with a plain account of what was lost. Uses the browser DOMParser.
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

/** The score and the import report: plain lines on what was kept but not editable, what was left out, and bars to check. */
export interface MusicXmlImport {
  score: ScoreModel;
  report: string[];
}

// Read into the model, or recomputed by Score from it (stems, accidentals, durations, voices), so never reported.
const NOTE_READ = new Set(['chord', 'grace', 'pitch', 'unpitched', 'rest', 'duration', 'voice', 'type', 'dot', 'time-modification', 'notations', 'tie', 'notehead', 'staff', 'beam', 'instrument', 'stem', 'accidental']);
const NOTATIONS_READ = new Set(['articulations', 'technical', 'slur', 'tuplet', 'tied']);
const MEASURE_READ = new Set(['attributes', 'direction', 'harmony', 'backup', 'forward', 'note', 'barline']);
const ATTRIBUTES_READ = new Set(['divisions', 'key', 'time', 'staves', 'clef']);

/** Plain names, singular and plural, for the report; elements not named here are listed as other markings. */
const NAMES: Record<string, [string, string]> = {
  'lyric line': ['lyric line', 'lyric lines'],
  'repeat ending': ['repeat ending', 'repeat endings'],
  'repeat sign': ['repeat sign', 'repeat signs'],
  'special barline': ['special barline', 'special barlines'],
  fermata: ['fermata', 'fermatas'],
  words: ['text direction', 'text directions'],
  metronome: ['metronome mark', 'metronome marks'],
  print: ['layout instruction', 'layout instructions'],
  transpose: ['transposition', 'transpositions'],
  ornaments: ['ornament', 'ornaments'],
  dynamics: ['dynamic mark', 'dynamic marks'],
  arpeggiate: ['arpeggio', 'arpeggios'],
  'non-arpeggiate': ['arpeggio', 'arpeggios'],
  glissando: ['glissando', 'glissandos'],
  slide: ['slide', 'slides'],
  pedal: ['pedal mark', 'pedal marks'],
  'octave-shift': ['octave line', 'octave lines'],
  rehearsal: ['rehearsal mark', 'rehearsal marks'],
  segno: ['segno', 'segnos'],
  coda: ['coda', 'codas'],
  sound: ['playback instruction', 'playback instructions'],
  'figured-bass': ['figured bass figure', 'figured bass figures'],
  'measure-style': ['bar style', 'bar styles'],
  'staff-details': ['staff setting', 'staff settings'],
  'part-symbol': ['staff bracket', 'staff brackets'],
  cue: ['cue note', 'cue notes'],
  bracket: ['line', 'lines'],
  dashes: ['line', 'lines'],
  'other-direction': ['other direction', 'other directions'],
};
const plural = (n: number, [one, many]: [string, string]) => `${n} ${n === 1 ? one : many}`;

/** "3 lyric lines, 2 repeat endings": named items by count, then the rest as other markings with their element names. */
function described(m: Map<string, number>): string {
  const named = new Map<string, number>();
  const other = new Map<string, number>();
  for (const [name, n] of m) {
    const words = NAMES[name];
    if (words) named.set(words[1], (named.get(words[1]) ?? 0) + n);
    else other.set(name, (other.get(name) ?? 0) + n);
  }
  const byPlural = new Map(Object.values(NAMES).map((w) => [w[1], w] as const));
  const items = [...named].sort(([a, x], [b, y]) => y - x || a.localeCompare(b)).map(([p, n]) => plural(n, byPlural.get(p)!));
  const otherN = [...other.values()].reduce((a, b) => a + b, 0);
  if (otherN) items.push(`${plural(otherN, ['other marking', 'other markings'])} (${[...other.keys()].sort().join(', ')})`);
  return items.join(', ');
}

/** The score only; Score's file open uses `importMusicXmlReport` to show what was left out. */
export function importMusicXml(xml: string): ScoreModel {
  return importMusicXmlReport(xml).score;
}

export function importMusicXmlReport(xml: string): MusicXmlImport {
  const left = new Map<string, number>();
  const kept = new Map<string, number>();
  const leave = (name: string) => left.set(name, (left.get(name) ?? 0) + 1);
  // Problems in the file itself, by bar: Score reads such bars as written, so the user should look at them.
  const problems: string[] = [];
  const keep = (name: string) => kept.set(name, (kept.get(name) ?? 0) + 1);
  // A lyric line is one verse of one part, however many syllables it has.
  const lyricLines = new Set<string>();
  const extra = (el: Element) => {
    return { format: 'musicxml' as const, element: el.localName, xml: new XMLSerializer().serializeToString(el).replace(/ xmlns="[^"]*"/g, '') };
  };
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
  const voiceOfPart: ((el: Element) => 0 | 1)[] = [];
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
    // Per staff, its lowest MusicXML voice number is voices[0] and any other is voices[1].
    const voiceNums = new Map<number, Set<number>>();
    for (const n of kids(xp, 'measure').flatMap((xm) => kids(xm, 'note'))) {
      const k = staffOf(n);
      if (!voiceNums.has(k)) voiceNums.set(k, new Set());
      voiceNums.get(k)!.add(Number(txt(n, 'voice') ?? 1));
    }
    const voiceOf = (el: Element): 0 | 1 => (Number(txt(el, 'voice') ?? 1) === Math.min(...(voiceNums.get(staffOf(el)) ?? [1])) ? 0 : 1);
    voiceOfPart[pi] = voiceOf;
    let drum = false;
    const slurOpen = new Map<string, string>();
    let pendingWedge: { k: number; mi: number; at: number; form: 'cres' | 'dim' } | null = null;
    let meter = { count: 4, unit: 4 };
    kids(xp, 'measure').forEach((xm, mi) => {
      if (pi === 0) measures[mi] = { meter };
      smAt(0, mi);
      let pos = 0;
      let end = 0;
      let mismatches = 0;
      let last: Event | null = null;
      const bar = `Bar ${xm.getAttribute('number') ?? mi + 1} of ${info.name}`;
      for (const el of Array.from(xm.children)) {
        if (!MEASURE_READ.has(el.localName)) leave(el.localName);
        end = Math.max(end, pos);
        switch (el.localName) {
          case 'barline': {
            // The final light-heavy bar is the score's own end barline; any other barline is kept as written.
            const isEnd = mi === kids(xp, 'measure').length - 1 && el.getAttribute('location') === 'right' && txt(el, 'bar-style') === 'light-heavy' && el.children.length === 1;
            if (!isEnd) {
              (smAt(0, mi).extras ??= []).push(extra(el));
              const endings = kids(el, 'ending').filter((x) => x.getAttribute('type') === 'start').length;
              if (endings) for (let i = 0; i < endings; i++) keep('repeat ending');
              else if (kid(el, 'repeat')) keep('repeat sign');
              else keep('special barline');
            }
            break;
          }
          case 'attributes': {
            for (const a of Array.from(el.children)) if (!ATTRIBUTES_READ.has(a.localName)) leave(a.localName);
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
            else if (words) leave('words');
            for (const t of kids(el, 'direction-type')) for (const c of Array.from(t.children)) {
              // A metronome mark shows the tempo its <sound> sets; without one the tempo would be lost.
              const read = ['words', 'dynamics', 'wedge'].includes(c.localName) || (c.localName === 'metronome' && !!snd?.getAttribute('tempo'));
              if (!read) leave(c.localName);
            }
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
            for (const c of Array.from(el.children)) if (!NOTE_READ.has(c.localName) && c.localName !== 'lyric') leave(c.localName);
            const notations = kid(el, 'notations');
            if (notations)
              for (const c of Array.from(notations.children)) {
                // A trill mark and its wavy line are read (the line is redrawn from the ties); other ornaments are left out.
                if (c.localName === 'ornaments') {
                  if (Array.from(c.children).some((o) => o.localName !== 'trill-mark' && o.localName !== 'wavy-line')) leave('ornaments');
                } else if (!NOTATIONS_READ.has(c.localName)) leave(c.localName);
              }
            const isChord = !!kid(el, 'chord');
            const dur = Number(txt(el, 'duration') ?? 0) * (480 / divisions);
            const typeName = txt(el, 'type');
            if (!isChord && !kid(el, 'grace') && typeName && BASE[typeName]) {
              const tmod = kid(el, 'time-modification');
              const dots = kids(el, 'dot').length;
              const written = (1920 / BASE[typeName]) * (2 - 1 / 2 ** dots) * (tmod ? Number(txt(tmod, 'normal-notes')) / Number(txt(tmod, 'actual-notes')) : 1);
              if (Math.abs(written - dur) > 1) mismatches++;
            }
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
              grace: kid(el, 'grace') ? true : undefined,
            };
            if (!ev.dur.tuplet) delete ev.dur.tuplet;
            if (!ev.grace) delete ev.grace;
            const nots = kid(el, 'notations');
            const arts = kid(nots, 'articulations');
            if (arts) for (const a of Array.from(arts.children)) ev.marks.push(a.localName === 'accent' ? 'accent' : a.localName === 'staccato' ? 'staccato' : 'tenuto');
            if (kid(kid(nots, 'technical'), 'open')) ev.marks.push('open');
            if (kid(kid(nots, 'ornaments'), 'trill-mark')) ev.marks.push('trill');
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
            const lyrics = kids(el, 'lyric');
            if (lyrics.length) {
              e.extras = lyrics.map(extra);
              for (const l of lyrics) lyricLines.add(`${xp.getAttribute('id')}:${l.getAttribute('number') ?? '1'}`);
            }
            const sm = smAt(staffOf(el), mi);
            for (let v = sm.voices.length; v <= voiceOf(el); v++) sm.voices.push({ events: [] });
            sm.voices[voiceOf(el)].events.push(e);
            last = e;
            pos += dur;
            break;
          }
        }
      }
      end = Math.max(end, pos);
      const length = (meter.count * 1920) / meter.unit;
      const beats = (t: number) => `${+(t / (1920 / meter.unit)).toFixed(2)}`;
      if (end > length + 1) problems.push(`${bar} is overfull: ${beats(end)} beats in a ${meter.count}/${meter.unit} bar.`);
      else if (end < length - 1 && xm.getAttribute('implicit') !== 'yes') problems.push(`${bar} is underfull: ${beats(end)} beats in a ${meter.count}/${meter.unit} bar.`);
      if (mismatches) problems.push(`${bar}: ${mismatches === 1 ? 'a note lasts longer or shorter than its written value' : `${mismatches} notes last longer or shorter than their written value`}.`);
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
        for (const { events } of sm.voices) {
          const evs = events.filter((e) => !e.grace);
          evs.forEach((e, i) => {
            if (e.dur.tuplet) {
              if (!evs[i - 1]?.dur.tuplet) g++;
              e.dur.tuplet.group = `x${k ? `${k}-` : ''}${mi}-${g}`;
            }
          });
        }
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
      const state = staves.map(() => ({ ei: [-1, -1], group: [0, 0], open: [false, false] }));
      for (const el of kids(xm, 'note')) {
        if (kid(el, 'chord')) continue;
        const k = Math.min(staves.length - 1, Math.max(0, Number(txt(el, 'staff') ?? 1) - 1));
        const vi = voiceOfPart[pi](el);
        const st = state[k];
        st.ei[vi]++;
        // Grace notes are never beamed with the notes around them.
        if (kid(el, 'grace')) continue;
        const b = kids(el, 'beam').find((x) => x.getAttribute('number') === '1')?.textContent;
        if (b === 'begin') {
          st.open[vi] = true;
          st.group[vi]++;
        }
        const ev = staves[k].measures[mi].voices[vi]?.events[st.ei[vi]];
        if (st.open[vi] && ev) ev.beam = `${staves[k].id}b${mi}${vi ? 'v2' : ''}g${st.group[vi]}`;
        if (b === 'end') st.open[vi] = false;
      }
    });
  });
  if (measures.length) measures[measures.length - 1].barline = 'end';
  if (lyricLines.size) kept.set('lyric line', lyricLines.size);
  const report: string[] = [];
  if (kept.size) report.push(`Kept but not editable: ${described(kept)}.`);
  if (left.size) report.push(`Not imported: ${described(left)}.`);
  const MAX = 10;
  report.push(...problems.slice(0, MAX));
  if (problems.length > MAX) report.push(`And ${problems.length - MAX} more bars like these.`);
  return {
    score: {
      schemaVersion: SCHEMA_VERSION,
      meta: { title, composer, pageSize: 'A4', chordStyle: 'standard', swing },
      measures,
      parts,
      harmony,
    },
    report,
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
