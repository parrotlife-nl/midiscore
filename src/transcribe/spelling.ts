/** Key detection (Krumhansl–Schmuckler), pitch spelling and accidentals (proposal §6.8). */
import type { KeySig, ScoreModel, Spelling } from '../model/score';

const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

const STEPS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
const NATURAL_PC = [0, 2, 4, 5, 7, 9, 11];
/** Major key names by fifths, from -7 to 7. */
const MAJOR_TONICS = ['Cb', 'Gb', 'Db', 'Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#'];
const MINOR_TONICS = ['Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#', 'G#', 'D#', 'A#'];

/** Major-key fifths for a tonic pitch class (F# preferred over Gb, Db over C#). */
const MAJOR_FIFTHS_BY_PC = [0, -5, 2, -3, 4, -1, 6, 1, -4, 3, -2, 5];
/** Minor-key fifths for a tonic pitch class (Eb minor over D# minor, C# minor, F# minor). */
const MINOR_FIFTHS_BY_PC = [-3, 4, -1, -6, 1, -4, 3, -2, 5, 0, -5, 2];

function correlate(a: number[], b: number[]): number {
  const n = a.length;
  const ma = a.reduce((s, x) => s + x, 0) / n;
  const mb = b.reduce((s, x) => s + x, 0) / n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return da && db ? num / Math.sqrt(da * db) : 0;
}

export interface KeyCandidate extends KeySig {
  score: number;
}

/** Best and runner-up key for a duration-weighted pitch-class histogram. */
export function detectKey(hist: number[]): KeyCandidate[] {
  const out: KeyCandidate[] = [];
  if (hist.every((x) => x === 0)) return [{ fifths: 0, mode: 'major', score: 0 }, { fifths: 0, mode: 'minor', score: 0 }];
  for (let tonic = 0; tonic < 12; tonic++) {
    const rot = (p: number[]) => p.map((_, i) => p[(i - tonic + 12) % 12]);
    out.push({ fifths: MAJOR_FIFTHS_BY_PC[tonic], mode: 'major', score: correlate(hist, rot(MAJOR)) });
    out.push({ fifths: MINOR_FIFTHS_BY_PC[tonic], mode: 'minor', score: correlate(hist, rot(MINOR)) });
  }
  out.sort((a, b) => b.score - a.score);
  return out.slice(0, 2);
}

export function keyName(k: KeySig): string {
  const name = (k.mode === 'major' ? MAJOR_TONICS : MINOR_TONICS)[k.fifths + 7] ?? 'C';
  return `${name.replace('#', '♯').replace('b', '♭')} ${k.mode}`;
}

function tonicOf(k: KeySig): { letter: number; pc: number } {
  const name = (k.mode === 'major' ? MAJOR_TONICS : MINOR_TONICS)[k.fifths + 7] ?? 'C';
  const letter = STEPS.indexOf(name[0]);
  const alter = name.length > 1 ? (name[1] === '#' ? 1 : -1) : 0;
  return { letter, pc: (NATURAL_PC[letter] + alter + 12) % 12 };
}

// Scale degree (0–6) per semitone above the tonic: [default, going up, going down].
const MAJOR_DEG: [number, number, number][] = [
  [0, 0, 0], [1, 0, 1], [1, 1, 1], [2, 1, 2], [2, 2, 2], [3, 3, 3],
  [3, 3, 4], [4, 4, 4], [5, 4, 5], [5, 5, 5], [6, 5, 6], [6, 6, 6],
];
const MINOR_DEG: [number, number, number][] = [
  [0, 0, 0], [1, 0, 1], [1, 1, 1], [2, 2, 2], [2, 2, 2], [3, 3, 3],
  [3, 3, 4], [4, 4, 4], [5, 5, 5], [5, 5, 5], [6, 6, 6], [6, 6, 6],
];

/**
 * Spell a MIDI pitch in a key: scale notes use the key's letters; chromatic notes follow the key and the
 * direction of the line (dir > 0 up, < 0 down, 0 unknown).
 */
export function spell(pitch: number, key: KeySig, dir = 0): Spelling {
  const t = tonicOf(key);
  const pc = ((pitch % 12) + 12) % 12;
  const rel = (pc - t.pc + 12) % 12;
  const table = key.mode === 'major' ? MAJOR_DEG : MINOR_DEG;
  let [def, up, down] = table[rel];
  if (key.mode === 'major' && rel === 1) def = key.fifths >= 0 ? 0 : 1;
  const deg = dir > 0 ? up : dir < 0 ? down : def;
  return spellWithLetter(pitch, (t.letter + deg) % 7);
}

export function spellWithLetter(pitch: number, letter: number): Spelling {
  const pc = ((pitch % 12) + 12) % 12;
  let alter = pc - NATURAL_PC[letter];
  if (alter > 6) alter -= 12;
  if (alter < -6) alter += 12;
  const octave = Math.round((pitch - alter - NATURAL_PC[letter]) / 12) - 1;
  return { step: STEPS[letter], alter, octave };
}

/** Enharmonic alternative (F♯ ↔ G♭); prefers single accidentals. */
export function respell(pitch: number, s: Spelling): Spelling {
  const letter = STEPS.indexOf(s.step);
  const opts = [-1, 1, -2, 2].map((d) => spellWithLetter(pitch, (letter + d + 7) % 7)).filter((o) => Math.abs(o.alter) <= 1);
  opts.sort((a, b) => Math.abs(a.alter) - Math.abs(b.alter));
  return opts[0] ?? s;
}

export const spellingPitch = (s: Spelling) => (s.octave + 1) * 12 + NATURAL_PC[STEPS.indexOf(s.step)] + s.alter;

/** Alteration of each letter (C..B) in a key signature. */
export function keyAlters(fifths: number): number[] {
  const alters = [0, 0, 0, 0, 0, 0, 0];
  const sharpOrder = [3, 0, 4, 1, 5, 2, 6]; // F C G D A E B
  const flatOrder = [6, 2, 5, 1, 4, 0, 3]; // B E A D G C F
  if (fifths > 0) for (let i = 0; i < fifths; i++) alters[sharpOrder[i]] = 1;
  if (fifths < 0) for (let i = 0; i < -fifths; i++) alters[flatOrder[i]] = -1;
  return alters;
}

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
