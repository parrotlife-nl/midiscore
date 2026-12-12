/** MusicXML 4.0 export (proposal §5.7), generated from the score model, written against the full hierarchy (§7.1). */
import { barTicks, fracToTicks, vocabularyMode, type ChordSymbol } from '@miditools/core';
import type { ClefName, Event, Note, Part, ScoreModel } from '../model/score';
import { durTicks } from '../transcribe/beams';
import { layoutAccidentals } from '../transcribe/accidentals';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const TYPE_NAME: Record<number, string> = { 1: 'whole', 2: 'half', 4: 'quarter', 8: 'eighth', 16: '16th', 32: '32nd', 64: '64th' };
const ACCID_NAME: Record<string, string> = { s: 'sharp', f: 'flat', n: 'natural', ss: 'double-sharp', ff: 'flat-flat' };

export const KIND_XML: Record<string, { kind: string; text?: string; degrees?: string }> = {
  maj: { kind: 'major' },
  min: { kind: 'minor' },
  dim: { kind: 'diminished' },
  aug: { kind: 'augmented' },
  sus2: { kind: 'suspended-second' },
  sus4: { kind: 'suspended-fourth' },
  '6': { kind: 'major-sixth' },
  m6: { kind: 'minor-sixth' },
  '7': { kind: 'dominant' },
  maj7: { kind: 'major-seventh' },
  m7: { kind: 'minor-seventh' },
  m7b5: { kind: 'half-diminished' },
  dim7: { kind: 'diminished-seventh' },
  add9: { kind: 'major', text: 'add9', degrees: '<degree><degree-value>9</degree-value><degree-alter>0</degree-alter><degree-type>add</degree-type></degree>' },
  '9': { kind: 'dominant-ninth' },
};

function clefXml(c: ClefName): string {
  switch (c) {
    case 'treble':
      return '<clef><sign>G</sign><line>2</line></clef>';
    case 'treble8va':
      return '<clef><sign>G</sign><line>2</line><clef-octave-change>1</clef-octave-change></clef>';
    case 'treble8vb':
      return '<clef><sign>G</sign><line>2</line><clef-octave-change>-1</clef-octave-change></clef>';
    case 'bass':
      return '<clef><sign>F</sign><line>4</line></clef>';
    case 'bass8vb':
      return '<clef><sign>F</sign><line>4</line><clef-octave-change>-1</clef-octave-change></clef>';
    case 'perc':
      return '<clef><sign>percussion</sign></clef>';
  }
}

function harmonyXml(h: ChordSymbol): string {
  const k = KIND_XML[h.kind] ?? { kind: 'major' };
  const alter = (a: number) => (a ? `<root-alter>${a}</root-alter>` : '');
  let x = `<harmony print-frame="no"><root><root-step>${h.root.step}</root-step>${alter(h.root.alter)}</root><kind${k.text ? ` text="${k.text}"` : ''}>${k.kind}</kind>`;
  if (h.bass) x += `<bass><bass-step>${h.bass.step}</bass-step>${h.bass.alter ? `<bass-alter>${h.bass.alter}</bass-alter>` : ''}</bass>`;
  if (k.degrees) x += k.degrees;
  return x + '</harmony>';
}

const instrId = (p: Part, pitch: number) => `${p.id}-I${pitch}`;

export function exportMusicXml(score: ScoreModel): string {
  layoutAccidentals(score);
  const o: string[] = [];
  o.push('<?xml version="1.0" encoding="UTF-8" standalone="no"?>');
  o.push('<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">');
  o.push('<score-partwise version="4.0">');
  o.push(`<work><work-title>${esc(score.meta.title || 'Untitled')}</work-title></work>`);
  o.push('<identification>');
  if (score.meta.composer) o.push(`<creator type="composer">${esc(score.meta.composer)}</creator>`);
  o.push('<encoding><software>Miditools Score</software></encoding></identification>');
  o.push('<part-list>');
  for (const p of score.parts) {
    o.push(`<score-part id="${p.id}"><part-name>${esc(p.name)}</part-name><part-abbreviation>${esc(p.abbr)}</part-abbreviation>`);
    const ch = (p.channel ?? 0) + 1;
    if (p.drum) {
      const pitches = drumPitches(p);
      for (const pi of pitches) {
        const name = p.drumMap?.find((d) => d.notes.includes(pi))?.name ?? `Note ${pi}`;
        o.push(`<score-instrument id="${instrId(p, pi)}"><instrument-name>${esc(name)}</instrument-name></score-instrument>`);
      }
      for (const pi of pitches) o.push(`<midi-instrument id="${instrId(p, pi)}"><midi-channel>${ch}</midi-channel><midi-unpitched>${pi + 1}</midi-unpitched></midi-instrument>`);
    } else {
      o.push(`<score-instrument id="${p.id}-I1"><instrument-name>${esc(p.name)}</instrument-name></score-instrument>`);
      o.push(`<midi-instrument id="${p.id}-I1"><midi-channel>${ch}</midi-channel></midi-instrument>`);
    }
    o.push('</score-part>');
  }
  o.push('</part-list>');

  score.parts.forEach((p, pi) => {
    o.push(`<part id="${p.id}">`);
    const multi = p.staves.length > 1;
    // Ties and slurs are followed per staff: a grand staff's hands are separate lines.
    const track = p.staves.map(() => ({ tied: [new Set<number>()], trilled: [] as Set<number>[], slurNum: new Map<string, number>() }));
    let nextSlur = 1;
    score.measures.forEach((info, mi) => {
      const prev = score.measures[mi - 1];
      o.push(`<measure number="${mi + 1}">`);
      const attrs: string[] = [];
      if (mi === 0) attrs.push('<divisions>480</divisions>');
      if (info.key) attrs.push(`<key><fifths>${info.key.fifths}</fifths><mode>${vocabularyMode(info.key.mode)!.musicxml}</mode></key>`);
      if (mi === 0 || info.meter.count !== prev.meter.count || info.meter.unit !== prev.meter.unit) attrs.push(`<time><beats>${info.meter.count}</beats><beat-type>${info.meter.unit}</beat-type></time>`);
      if (mi === 0 && multi) attrs.push(`<staves>${p.staves.length}</staves>`);
      p.staves.forEach((st, k) => {
        const clef = st.clefs.find((c) => c.measure === mi);
        if (clef) attrs.push(multi ? clefXml(clef.clef).replace('<clef>', `<clef number="${k + 1}">`) : clefXml(clef.clef));
      });
      if (attrs.length) o.push(`<attributes>${attrs.join('')}</attributes>`);

      p.staves.forEach((st, k) => {
        const m = st.measures[mi];
        if (!m) return;
        if (k > 0) o.push(`<backup><duration>${barTicks(info.meter)}</duration></backup>`);
        const staffXml = multi ? `<staff>${k + 1}</staff>` : '';
        // directions by position
        const dirs: { at: number; xml: string }[] = [];
        if (pi === 0 && k === 0) {
          if (info.tempo !== undefined) {
            const compound = info.meter.unit >= 8 && info.meter.count % 3 === 0;
            const shown = compound ? Math.round(((info.tempo * 2) / 3) * 10) / 10 : info.tempo;
            dirs.push({ at: 0, xml: `<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit>${compound ? '<beat-unit-dot/>' : ''}<per-minute>${shown}</per-minute></metronome></direction-type><sound tempo="${info.tempo}"/></direction>` });
          }
          if (mi === 0 && score.meta.swing) {
            dirs.push({ at: 0, xml: `<direction placement="above"><direction-type><words>Swing ${Math.round(score.meta.swing * 100)}%</words></direction-type></direction>` });
          }
          for (const h of score.harmony.filter((x) => x.measure === mi)) dirs.push({ at: fracToTicks(h.at), xml: harmonyXml(h.symbol) + (h.extras ?? []).map((e) => e.xml).join('') });
        }
        for (const d of m.dynamics ?? []) dirs.push({ at: fracToTicks(d.at), xml: `<direction placement="below"><direction-type><dynamics><${d.mark}/></dynamics></direction-type></direction>` });
        for (const h of m.hairpins ?? []) dirs.push({ at: fracToTicks(h.at), xml: `<direction placement="below"><direction-type><wedge type="${h.form === 'cres' ? 'crescendo' : 'diminuendo'}" number="1"/></direction-type></direction>` });
        st.measures.forEach((om, omi) => {
          for (const h of om.hairpins ?? []) if (h.endMeasure === mi && omi <= mi) dirs.push({ at: fracToTicks(h.endAt), xml: '<direction><direction-type><wedge type="stop" number="1"/></direction-type></direction>' });
        });
        dirs.sort((a, b) => a.at - b.at);

        let di = 0;
        const two = m.voices.length > 1;
        (m.voices.length ? m.voices : [{ events: [] }]).forEach(({ events }, vi) => {
          const voice = k * 4 + 1 + vi;
          // A second voice starts again at the bar line; forwards keep its gaps so the next backup lands on the bar line.
          let cursor = 0;
          if (vi > 0) o.push(`<backup><duration>${barTicks(info.meter)}</duration></backup>`);
          const forward = (to: number) => {
            if (vi > 0 && to > cursor) o.push(`<forward><duration>${to - cursor}</duration><voice>${voice}</voice>${staffXml}</forward>`);
          };
          const stem = two ? (vi === 0 ? 'up' : 'down') : undefined;
          const tied = (track[k].tied[vi] ??= new Set());
          const beamLevels = computeBeamLevels(events);
          events.forEach((e, ei) => {
            const start = fracToTicks(e.at);
            const len = e.kind === 'rest' && e.measureRest ? barTicks(info.meter) : durTicks(e);
            forward(start);
            // A grace note takes no time in the bar, so it never moves the cursor.
            if (!e.grace) cursor = Math.max(cursor, start + len);
            const nextStart = ei + 1 < events.length ? fracToTicks(events[ei + 1].at) : Infinity;
            while (vi === 0 && di < dirs.length && dirs[di].at < nextStart) {
              const off = Math.max(0, dirs[di].at - start);
              o.push(off ? dirs[di].xml.replace(/<\/direction>$/, `<offset>${off}</offset></direction>`).replace(/<\/harmony>$/, `<offset>${off}</offset></harmony>`) : dirs[di].xml);
              di++;
            }
            const tupletStart = e.dur.tuplet && prevTimed(events, ei)?.dur.tuplet?.group !== e.dur.tuplet.group;
            const tupletStop = e.dur.tuplet && nextTimed(events, ei)?.dur.tuplet?.group !== e.dur.tuplet.group;
            if (e.kind === 'rest') {
              o.push(`<note><rest${e.measureRest ? ' measure="yes"' : ''}/><duration>${len}</duration><voice>${voice}</voice>${e.measureRest ? '' : typeXml(e)}${staffXml}${tupletXml(e, tupletStart, tupletStop)}${(e.extras ?? []).map((x) => x.xml).join('')}</note>`);
              return;
            }
            e.notes.forEach((n, ni) => {
              o.push(noteXml(p, e, n, ni, len, voice, staffXml, tied, (track[k].trilled[vi] ??= new Set()), track[k].slurNum, () => nextSlur++, beamLevels[ei], tupletStart && ni === 0, tupletStop && ni === 0, stem));
            });
          });
          forward(barTicks(info.meter));
          if (vi === 0) while (di < dirs.length) o.push(dirs[di++].xml);
        });
      });
      if (info.barline === 'end' && mi === score.measures.length - 1) o.push('<barline location="right"><bar-style>light-heavy</bar-style></barline>');
      for (const st of p.staves) for (const x of st.measures[mi]?.extras ?? []) o.push(x.xml);
      o.push('</measure>');
    });
    o.push('</part>');
  });
  o.push('</score-partwise>');
  return o.join('\n');
}

const prevTimed = (events: Event[], i: number) => events.slice(0, i).reverse().find((e) => !e.grace);
const nextTimed = (events: Event[], i: number) => events.slice(i + 1).find((e) => !e.grace);

function drumPitches(p: Part): number[] {
  const s = new Set<number>();
  for (const st of p.staves) for (const m of st.measures) for (const v of m.voices) for (const e of v.events) if (e.kind === 'note') for (const n of e.notes) s.add(n.pitch);
  return [...s].sort((a, b) => a - b);
}

function typeXml(e: Event): string {
  let x = `<type>${TYPE_NAME[e.dur.base] ?? 'quarter'}</type>`;
  for (let i = 0; i < e.dur.dots; i++) x += '<dot/>';
  if (e.dur.tuplet) x += `<time-modification><actual-notes>${e.dur.tuplet.actual}</actual-notes><normal-notes>${e.dur.tuplet.normal}</normal-notes></time-modification>`;
  return x;
}

function tupletXml(e: Event, start: boolean | undefined, stop: boolean | undefined): string {
  if (!e.dur.tuplet || (!start && !stop)) return '';
  return `<notations>${start ? '<tuplet type="start" number="1"/>' : ''}${stop ? '<tuplet type="stop" number="1"/>' : ''}</notations>`;
}

function noteXml(
  p: Part,
  e: Event & { kind: 'note' },
  n: Note,
  ni: number,
  len: number,
  voice: number,
  staffXml: string,
  tied: Set<number>,
  trilled: Set<number>,
  slurNum: Map<string, number>,
  newSlur: () => number,
  beams: string[] | undefined,
  tStart: boolean | undefined,
  tStop: boolean | undefined,
  stem: 'up' | 'down' | undefined,
): string {
  const parts: string[] = [`<note dynamics="${((n.vel * 100) / 90).toFixed(2)}">`];
  // A grace note has no <duration>: it takes no time in the bar.
  if (e.grace) parts.push('<grace slash="yes"/>');
  if (ni > 0) parts.push('<chord/>');
  if (p.drum) parts.push(`<unpitched><display-step>${n.spelling.step}</display-step><display-octave>${n.spelling.octave}</display-octave></unpitched>`);
  else parts.push(`<pitch><step>${n.spelling.step}</step>${n.spelling.alter ? `<alter>${n.spelling.alter}</alter>` : ''}<octave>${n.spelling.octave}</octave></pitch>`);
  if (!e.grace) parts.push(`<duration>${len}</duration>`);
  const tieStop = tied.has(n.pitch);
  if (tieStop) parts.push('<tie type="stop"/>');
  if (n.tieToNext) parts.push('<tie type="start"/>');
  if (p.drum) parts.push(`<instrument id="${instrId(p, n.pitch)}"/>`);
  parts.push(`<voice>${voice}</voice>`);
  parts.push(typeXml(e));
  if (n.accid && !p.drum) parts.push(`<accidental${n.cautionary ? ' cautionary="yes" parentheses="yes"' : ''}>${ACCID_NAME[n.accid]}</accidental>`);
  if (p.drum) parts.push('<stem>up</stem>');
  else if (stem) parts.push(`<stem>${stem}</stem>`);
  if (n.head === 'x' || n.ghost) parts.push(`<notehead${n.ghost ? ' parentheses="yes"' : ''}>${n.head === 'x' ? 'x' : 'normal'}</notehead>`);
  if (staffXml) parts.push(staffXml);
  if (ni === 0 && beams) beams.forEach((b, i) => parts.push(`<beam number="${i + 1}">${b}</beam>`));
  const nots: string[] = [];
  if (tieStop) nots.push('<tied type="stop"/>');
  if (n.tieToNext) nots.push('<tied type="start"/>');
  if (ni === 0) {
    for (const s of e.slurs ?? []) {
      const id = s.slice(2);
      if (s.startsWith('s:')) {
        const num = (newSlur() % 6) + 1;
        slurNum.set(id, num);
        nots.push(`<slur type="start" number="${num}"/>`);
      } else nots.push(`<slur type="stop" number="${slurNum.get(id) ?? 1}"/>`);
    }
    if (tStart) nots.push('<tuplet type="start" number="1"/>');
    if (tStop) nots.push('<tuplet type="stop" number="1"/>');
    const arts = e.marks.filter((m) => m !== 'open' && m !== 'trill').map((m) => (m === 'accent' ? '<accent/>' : m === 'staccato' ? '<staccato/>' : '<tenuto/>'));
    if (arts.length) nots.push(`<articulations>${arts.join('')}</articulations>`);
    if (e.marks.includes('open')) nots.push('<technical><open/></technical>');
  }
  // A tied trill gets a wavy line from its first to its last note; `trilled` holds pitches inside such a chain.
  const trill = ni === 0 && e.marks.includes('trill');
  const wavyStop = tieStop && !n.tieToNext && trilled.has(n.pitch);
  if (trill || wavyStop) {
    const orn = [trill ? '<trill-mark/>' : '', trill && n.tieToNext ? '<wavy-line type="start" number="1"/>' : '', wavyStop ? '<wavy-line type="stop" number="1"/>' : ''];
    nots.push(`<ornaments>${orn.join('')}</ornaments>`);
  }
  if (trill && n.tieToNext) trilled.add(n.pitch);
  else if (!n.tieToNext) trilled.delete(n.pitch);
  if (nots.length) parts.push(`<notations>${nots.join('')}</notations>`);
  for (const x of n === e.notes[0] ? e.extras ?? [] : []) parts.push(x.xml);
  parts.push('</note>');
  if (n.tieToNext) tied.add(n.pitch);
  else if (tieStop) tied.delete(n.pitch);
  return parts.join('');
}

/** MusicXML beam values per event; grace notes carry none and do not interrupt the beam around them. */
function computeBeamLevels(events: Event[]): (string[] | undefined)[] {
  const idx = events.flatMap((e, i) => (e.grace ? [] : [i]));
  const levels = beamLevels(idx.map((i) => events[i]));
  const out: (string[] | undefined)[] = events.map(() => undefined);
  idx.forEach((i, k) => (out[i] = levels[k]));
  return out;
}

/** MusicXML beam values per event (level 1 = 8ths, level 2 = 16ths, …). */
function beamLevels(events: Event[]): (string[] | undefined)[] {
  const out: (string[] | undefined)[] = events.map(() => undefined);
  let i = 0;
  while (i < events.length) {
    const b = events[i].beam;
    if (!b) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < events.length && events[j + 1].beam === b) j++;
    const levelsOf = (e: Event) => Math.max(1, Math.log2(e.dur.base) - 2);
    for (let k = i; k <= j; k++) {
      const lv = levelsOf(events[k]);
      const vals: string[] = [];
      for (let l = 1; l <= lv; l++) {
        const prevHas = k > i && levelsOf(events[k - 1]) >= l;
        const nextHas = k < j && levelsOf(events[k + 1]) >= l;
        if (l === 1) vals.push(k === i ? 'begin' : k === j ? 'end' : 'continue');
        else if (prevHas && nextHas) vals.push('continue');
        else if (prevHas) vals.push('end');
        else if (nextHas) vals.push('begin');
        else vals.push(k === j ? 'backward hook' : 'forward hook');
      }
      out[k] = vals;
    }
    i = j + 1;
  }
  return out;
}
