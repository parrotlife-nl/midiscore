/** ScoreModel → MEI 5 for Verovio (proposal §7). Only the engrave module knows about MEI. */
import { chordText, fracToTicks, vocabularyMode } from '@miditools/core';
import type { ClefName, Event, Mark, Note, ScoreModel } from '../model/score';
import { layoutAccidentals } from '../transcribe/accidentals';
import { durTicks } from '../transcribe/beams';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const CLEF_ATTR: Record<ClefName, string> = {
  treble: 'clef.shape="G" clef.line="2"',
  treble8va: 'clef.shape="G" clef.line="2" clef.dis="8" clef.dis.place="above"',
  treble8vb: 'clef.shape="G" clef.line="2" clef.dis="8" clef.dis.place="below"',
  bass: 'clef.shape="F" clef.line="4"',
  bass8vb: 'clef.shape="F" clef.line="4" clef.dis="8" clef.dis.place="below"',
  perc: 'clef.shape="perc"',
};

const keySig = (f: number) => (f === 0 ? '0' : f > 0 ? `${f}s` : `${-f}f`);
const ARTIC: Record<Exclude<Mark, 'trill'>, string> = { accent: 'acc', staccato: 'stacc', tenuto: 'ten', open: 'open' };

export const meiNoteId = (e: Event, n: Note) => (e.kind === 'note' && e.notes.length === 1 ? e.id : n.id);

export interface MeiOptions {
  /** Only these part ids (in this order). Default: all. */
  partIds?: string[];
  /** Last measure index to include (live notation). */
  upTo?: number;
}

export function scoreToMei(score: ScoreModel, opts: MeiOptions = {}): string {
  layoutAccidentals(score);
  const parts = opts.partIds ? opts.partIds.map((id) => score.parts.find((p) => p.id === id)!).filter(Boolean) : score.parts;
  const nMeasures = Math.min(score.measures.length, (opts.upTo ?? Infinity) + 1);
  const m0 = score.measures[0];
  const key0 = m0?.key ?? { fifths: 0, mode: 'major' };
  const out: string[] = [];
  out.push('<?xml version="1.0" encoding="UTF-8"?>');
  out.push('<mei xmlns="http://www.music-encoding.org/ns/mei" meiversion="5.0">');
  out.push('<meiHead><fileDesc><titleStmt>');
  out.push(`<title>${esc(score.meta.title || 'Untitled')}</title>`);
  if (score.meta.composer) out.push(`<respStmt><persName role="composer">${esc(score.meta.composer)}</persName></respStmt>`);
  out.push('</titleStmt><pubStmt/></fileDesc></meiHead>');
  out.push('<music><body><mdiv><score>');
  // MEI key.mode takes the same names as MusicXML <mode>.
  out.push(`<scoreDef meter.count="${m0?.meter.count ?? 4}" meter.unit="${m0?.meter.unit ?? 4}" key.sig="${keySig(key0.fifths)}" key.mode="${vocabularyMode(key0.mode)!.musicxml}">`);
  // Every staff of every part gets its own MEI staff number, in reading order.
  const staves = parts.flatMap((p) => p.staves.map((st) => ({ p, st, clef: st.clefs[0]?.clef ?? (p.drum ? 'perc' : 'treble') })));
  const label = (p: (typeof parts)[number]) => `<label>${esc(p.name)}</label><labelAbbr>${esc(p.abbr)}</labelAbbr>`;
  out.push(`<staffGrp${parts.length > 1 ? ' symbol="bracket"' : ''} bar.thru="false">`);
  let n = 0;
  for (const p of parts) {
    const defs = p.staves.map(() => `<staffDef n="${++n}" lines="5" ${CLEF_ATTR[staves[n - 1].clef]}>${p.staves.length === 1 ? label(p) : ''}</staffDef>`);
    // A grand staff: one braced group, barlines through both staves, the part's name on the group.
    out.push(p.staves.length === 1 ? defs[0] : `<staffGrp symbol="brace" bar.thru="true">${label(p)}${defs.join('')}</staffGrp>`);
  }
  out.push('</staffGrp></scoreDef><section>');

  // index of all events in reading order per staff and voice, for ties and slurs: they stay within one voice
  const flat = staves.map(({ st }) => {
    const lists: { e: Event; mi: number }[][] = [];
    st.measures.slice(0, nMeasures).forEach((m, mi) => m.voices.forEach((v, vi) => v.events.forEach((e) => (lists[vi] ??= []).push({ e, mi }))));
    return lists;
  });

  for (let mi = 0; mi < nMeasures; mi++) {
    const info = score.measures[mi];
    if (mi > 0) {
      const prev = score.measures[mi - 1];
      const attrs: string[] = [];
      if (info.meter.count !== prev.meter.count || info.meter.unit !== prev.meter.unit) attrs.push(`meter.count="${info.meter.count}" meter.unit="${info.meter.unit}"`);
      if (info.key) attrs.push(`key.sig="${keySig(info.key.fifths)}" key.mode="${vocabularyMode(info.key.mode)!.musicxml}"`);
      if (attrs.length) out.push(`<scoreDef ${attrs.join(' ')}/>`);
    }
    const right = info.barline === 'end' && mi === nMeasures - 1 ? ' right="end"' : info.barline === 'double' ? ' right="dbl"' : '';
    out.push(`<measure n="${mi + 1}" xml:id="m${mi + 1}"${right}>`);
    const control: string[] = [];
    const unitTicks = 1920 / info.meter.unit;
    const tstamp = (ticks: number) => +(1 + ticks / unitTicks).toFixed(4);
    staves.forEach(({ p, st, clef }, si) => {
      const sm = st.measures[mi];
      // Verovio stems a bar's first layer up and its second down when both are present.
      (sm?.voices.length ? sm.voices : [{ events: [] }]).forEach((v, vi) => {
        out.push(`${vi === 0 ? `<staff n="${si + 1}">` : '</layer>'}<layer n="${vi + 1}">`);
        writeEvents(out, v.events, p.drum, clef);
      });
      out.push('</layer></staff>');
      // ties, slurs
      for (const list of flat[si]) for (let k = 0; k < list.length; k++) {
        const { e, mi: emi } = list[k];
        if (emi !== mi || e.kind !== 'note') continue;
        for (const n of e.notes) {
          if (!n.tieToNext) continue;
          for (let j = k + 1; j < list.length && j < k + 4; j++) {
            const nx = list[j].e;
            if (nx.kind !== 'note') break;
            const target = nx.notes.find((x) => x.pitch === n.pitch);
            if (target) {
              control.push(`<tie startid="#${meiNoteId(e, n)}" endid="#${meiNoteId(nx, target)}"/>`);
              break;
            }
          }
        }
        if (e.marks.includes('trill')) {
          // The wavy line runs to the last note of the tie chain; Verovio draws it only with an end.
          let end = k;
          while (end + 1 < list.length && list[end].e.kind === 'note' && (list[end].e as Event & { kind: 'note' }).notes[0].tieToNext) end++;
          const span = end > k ? ` endid="#${list[end].e.id}" extender="true"` : '';
          control.push(`<trill startid="#${e.id}"${span} place="above"/>`);
        }
        for (const s of e.slurs ?? []) {
          if (!s.startsWith('s:')) continue;
          const sid = s.slice(2);
          const end = list.find((x) => x.e.slurs?.includes(`e:${sid}`));
          if (end) control.push(`<slur startid="#${e.id}" endid="#${end.e.id}" curvedir="above"/>`);
        }
      }
      for (const d of sm?.dynamics ?? []) control.push(`<dynam staff="${si + 1}" tstamp="${tstamp(fracToTicks(d.at))}" place="below">${d.mark}</dynam>`);
      for (const h of sm?.hairpins ?? []) {
        if (h.endMeasure >= nMeasures) continue;
        const endInfo = score.measures[h.endMeasure];
        const endTs = +(1 + fracToTicks(h.endAt) / (1920 / endInfo.meter.unit)).toFixed(4);
        control.push(`<hairpin form="${h.form}" staff="${si + 1}" tstamp="${tstamp(fracToTicks(h.at))}" tstamp2="${h.endMeasure - mi}m+${endTs}" place="below"/>`);
      }
    });
    if (info.tempo !== undefined && parts.length) {
      // The note symbol is drawn by the engraver post-process (see engraver.ts), not with a web font, so it survives PDF export.
      const compound = info.meter.unit >= 8 && info.meter.count % 3 === 0;
      const shown = compound ? (info.tempo * 2) / 3 : info.tempo;
      const pad = compound ? '     ' : '    ';
      control.push(`<tempo staff="1" tstamp="1" midi.bpm="${info.tempo}" place="above" type="${compound ? 'dotted' : 'plain'}">${pad}= ${formatBpm(Math.round(shown * 10) / 10)}</tempo>`);
    }
    if (mi === 0 && score.meta.swing && parts.length) {
      control.push(`<dir staff="1" tstamp="1" place="above">Swing ${Math.round(score.meta.swing * 100)}%</dir>`);
    }
    for (const h of score.harmony) {
      if (h.measure !== mi || !parts.length) continue;
      control.push(`<harm staff="1" tstamp="${tstamp(fracToTicks(h.at))}" place="above">${esc(chordText(h.symbol, score.meta.chordStyle))}</harm>`);
    }
    out.push(...control);
    out.push('</measure>');
  }
  out.push('</section></score></mdiv></body></music></mei>');
  return out.join('\n');
}

const formatBpm = (b: number) => (Number.isInteger(b) ? String(b) : b.toFixed(1));

function durAttr(e: Event): string {
  const dots = e.dur.dots ? ` dots="${e.dur.dots}"` : '';
  // Transcribed grace notes sound just before their main note (an acciaccatura, drawn with a slash).
  const grace = e.grace ? ' grace="unacc" stem.mod="1slash"' : '';
  return `dur="${e.dur.base}"${dots}${grace}`;
}

function articXml(e: Event): string {
  return e.marks.filter((m) => m !== 'trill').map((m) => `<artic artic="${ARTIC[m]}"${m === 'open' ? ' place="above"' : ''}/>`).join('');
}

function noteXml(n: Note, id: string, clef: ClefName, drum: boolean, extra = ''): string {
  // Verovio applies the octave of 8va/8vb clefs itself, so @oct is the sounding octave.
  void clef;
  const attrs = [`xml:id="${id}"`, `pname="${n.spelling.step.toLowerCase()}"`, `oct="${n.spelling.octave}"`];
  if (drum && n.head === 'x') attrs.push('head.shape="x"');
  if (n.ghost) attrs.push('head.mod="paren"');
  let accid = '';
  if (!drum && n.accid) {
    accid = n.cautionary ? `<accid accid="${n.accid}" func="caution" enclose="paren"/>` : `<accid accid="${n.accid}"/>`;
  } else if (!drum && n.spelling.alter) {
    accid = `<accid accid.ges="${n.spelling.alter > 0 ? 's'.repeat(n.spelling.alter) : 'f'.repeat(-n.spelling.alter)}"/>`;
  }
  return `<note ${attrs.join(' ')}${extra}>${accid}</note>`;
}

function eventXml(e: Event, drum: boolean, clef: ClefName): string {
  const stem = drum ? ' stem.dir="up"' : '';
  if (e.kind === 'rest') {
    if (e.measureRest) return `<mRest xml:id="${e.id}"/>`;
    return `<rest xml:id="${e.id}" ${durAttr(e)}/>`;
  }
  if (e.notes.length === 1) {
    const n = e.notes[0];
    const inner = noteXml(n, e.id, clef, drum, ` ${durAttr(e)}${stem}`);
    // move articulation inside the note element
    const art = articXml(e);
    return art ? inner.replace('</note>', `${art}</note>`) : inner;
  }
  return `<chord xml:id="${e.id}" ${durAttr(e)}${stem}>${e.notes.map((n) => noteXml(n, n.id, clef, drum)).join('')}${articXml(e)}</chord>`;
}

const nextTimed = (events: Event[], i: number) => events.slice(i + 1).find((e) => !e.grace);

function writeEvents(out: string[], events: Event[], drum: boolean, clef: ClefName): void {
  let i = 0;
  while (i < events.length) {
    const e = events[i];
    if (e.dur.tuplet) {
      const g = e.dur.tuplet.group;
      const grp: Event[] = [];
      while (i < events.length && (events[i].dur.tuplet?.group === g || (events[i].grace && nextTimed(events, i)?.dur.tuplet?.group === g))) grp.push(events[i++]);
      out.push(`<tuplet num="${e.dur.tuplet.actual}" numbase="${e.dur.tuplet.normal}" bracket.visible="${grp.some((x) => !x.beam) ? 'true' : 'false'}">`);
      writeBeamed(out, grp, drum, clef);
      out.push('</tuplet>');
      continue;
    }
    const grp: Event[] = [];
    while (i < events.length && !events[i].dur.tuplet) grp.push(events[i++]);
    writeBeamed(out, grp, drum, clef);
  }
}

function writeBeamed(out: string[], events: Event[], drum: boolean, clef: ClefName): void {
  let i = 0;
  while (i < events.length) {
    const e = events[i];
    if (e.beam) {
      const b = e.beam;
      const grp: Event[] = [];
      while (i < events.length && (events[i].beam === b || (events[i].grace && nextTimed(events, i)?.beam === b))) grp.push(events[i++]);
      out.push('<beam>' + grp.map((x) => eventXml(x, drum, clef)).join('') + '</beam>');
      continue;
    }
    if (e.grace && events[i + 1]?.grace) {
      const grp: Event[] = [];
      while (i < events.length && events[i].grace) grp.push(events[i++]);
      out.push('<beam>' + grp.map((x) => eventXml(x, drum, clef)).join('') + '</beam>');
      continue;
    }
    out.push(eventXml(e, drum, clef));
    i++;
  }
}

/** Sum of event durations in a measure, for consistency checks in tests. */
export function measureTicks(events: Event[]): number {
  return events.reduce((s, e) => s + durTicks(e), 0);
}
