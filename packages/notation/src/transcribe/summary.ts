/** Compact text form of a score, for tests and debugging. */
import type { Event, ScoreModel } from '../model/score';
import { chordText } from '@miditools/core';

const acc = (a: number) => (a > 0 ? '#'.repeat(a) : 'b'.repeat(-a));

export function eventText(e: Event): string {
  const d = `${e.dur.base}${'.'.repeat(e.dur.dots)}${e.dur.tuplet ? 't' : ''}`;
  if (e.kind === 'rest') return e.measureRest ? 'R' : `r${d}`;
  const ps = e.notes.map((n) => `${n.spelling.step}${acc(n.spelling.alter)}${n.spelling.octave}${n.head === 'x' ? 'x' : ''}${n.ghost ? '()' : ''}${n.tieToNext ? '~' : ''}`);
  const marks = e.marks.map((m) => ({ accent: '>', staccato: '.', tenuto: '-', open: 'o', trill: 'tr' })[m]).join('');
  const body = ps.length > 1 ? `[${ps.join(' ')}]` : ps[0];
  return `${e.grace ? 'grace ' : ''}${body}:${d}${marks}`;
}

export function summarize(score: ScoreModel): string {
  const lines: string[] = [];
  const m0 = score.measures[0];
  lines.push(`meter ${m0.meter.count}/${m0.meter.unit} key ${m0.key?.fifths}${m0.key?.mode?.[0]} tempo ${m0.tempo} bars ${score.measures.length}${score.meta.swing ? ` swing ${score.meta.swing}` : ''}`);
  for (const p of score.parts) {
    p.staves.forEach((st, k) => {
      lines.push(`${p.name}${p.staves.length > 1 ? ` staff ${k + 1}` : ''} (${st.clefs[0].clef})`);
      st.measures.forEach((m, i) => {
        // A second voice follows the first after ' || '.
        lines.push(`  ${i + 1}| ${m.voices.map((v) => v.events.map(eventText).join(' ')).join(' || ')}`);
      });
    });
  }
  if (score.harmony.length) lines.push('chords ' + score.harmony.map((h) => `${h.measure + 1}@${h.at.n}/${h.at.d}:${chordText(h.symbol, 'standard')}`).join(' '));
  return lines.join('\n');
}
