/** Which accidentals a score prints (proposal §6.8): engraving rules on top of core's spelling. */
import { keyAlters, STEPS } from '@miditools/core';
import type { ScoreModel } from '../model/score';

const ACCID: Record<number, 's' | 'f' | 'n' | 'ss' | 'ff'> = { 1: 's', [-1]: 'f', 0: 'n', 2: 'ss', [-2]: 'ff' };

/**
 * Decide which accidentals to print. Accidentals hold until the bar line; a note tied over a bar line prints
 * none; after such a tie the next note on that line that returns to the key signature gets a cautionary one.
 */
export function layoutAccidentals(score: ScoreModel): void {
  let key = score.measures[0]?.key ?? { fifths: 0, mode: 'major' };
  const keyPerBar = score.measures.map((m) => (m.key ? (key = m.key) : key));
  for (const part of score.parts) {
    if (part.drum) {
      for (const st of part.staves) for (const m of st.measures) for (const v of m.voices) for (const e of v.events) if (e.kind === 'note') for (const n of e.notes) delete n.accid;
      continue;
    }
    for (const st of part.staves) {
      let tiedIn = new Set<string>();
      st.measures.forEach((m, bi) => {
        const ka = keyAlters(keyPerBar[bi]?.fifths ?? 0);
        const state = new Map<string, number>();
        const caution = new Map<string, boolean>();
        const nextTied = new Set<string>();
        for (const v of m.voices) {
          let prevTie = new Set<string>();
          // notes tied from the previous bar's last event
          for (const e of v.events) {
            if (e.kind !== 'note') {
              prevTie = new Set();
              continue;
            }
            const nowTie = new Set<string>();
            for (const n of e.notes) {
              const line = `${n.spelling.step}${n.spelling.octave}`;
              const pkey = `${line}:${n.pitch}`;
              delete n.accid;
              delete n.cautionary;
              const isTieEnd = prevTie.has(pkey) || (e === v.events.find((x) => x.kind === 'note') && tiedIn.has(pkey));
              const cur = state.has(line) ? state.get(line)! : ka[STEPS.indexOf(n.spelling.step)];
              if (isTieEnd) {
                if (n.spelling.alter !== ka[STEPS.indexOf(n.spelling.step)]) caution.set(line, true);
              } else if (n.spelling.alter !== cur) {
                n.accid = ACCID[n.spelling.alter];
                state.set(line, n.spelling.alter);
              } else if (caution.get(line) && n.spelling.alter === ka[STEPS.indexOf(n.spelling.step)]) {
                n.accid = ACCID[n.spelling.alter];
                n.cautionary = true;
                caution.delete(line);
              }
              if (n.tieToNext) nowTie.add(pkey);
            }
            prevTie = nowTie;
          }
          for (const k of prevTie) nextTied.add(k);
        }
        tiedIn = nextTied;
      });
    }
  }
}
