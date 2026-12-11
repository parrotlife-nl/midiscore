/** Chord symbols (proposal §6.11). */
import type { ChordStyle, ChordSymbol, KeySig, Spelling } from '../model/music';
import { keyAlters, spell } from './spelling';

export const TEMPLATES: { kind: string; pcs: number[] }[] = [
  { kind: 'maj', pcs: [0, 4, 7] },
  { kind: 'min', pcs: [0, 3, 7] },
  { kind: 'dim', pcs: [0, 3, 6] },
  { kind: 'aug', pcs: [0, 4, 8] },
  { kind: 'sus2', pcs: [0, 2, 7] },
  { kind: 'sus4', pcs: [0, 5, 7] },
  { kind: '6', pcs: [0, 4, 7, 9] },
  { kind: 'm6', pcs: [0, 3, 7, 9] },
  { kind: '7', pcs: [0, 4, 7, 10] },
  { kind: 'maj7', pcs: [0, 4, 7, 11] },
  { kind: 'm7', pcs: [0, 3, 7, 10] },
  { kind: 'm7b5', pcs: [0, 3, 6, 10] },
  { kind: 'dim7', pcs: [0, 3, 6, 9] },
  { kind: 'add9', pcs: [0, 2, 4, 7] },
  { kind: '9', pcs: [0, 2, 4, 7, 10] },
];

const LABEL: Record<ChordStyle, Record<string, string>> = {
  standard: { maj: '', min: 'm', dim: 'dim', aug: 'aug', sus2: 'sus2', sus4: 'sus4', '6': '6', m6: 'm6', '7': '7', maj7: 'maj7', m7: 'm7', m7b5: 'm7♭5', dim7: 'dim7', add9: 'add9', '9': '9' },
  jazz: { maj: '', min: '–', dim: '°', aug: '+', sus2: 'sus2', sus4: 'sus4', '6': '6', m6: '–6', '7': '7', maj7: '△7', m7: '–7', m7b5: 'ø7', dim7: '°7', add9: 'add9', '9': '9' },
};

export const spellingText = (s: Spelling) => s.step + (s.alter > 0 ? '♯'.repeat(s.alter) : '♭'.repeat(-s.alter));

export function chordText(c: ChordSymbol, style: ChordStyle): string {
  const base = spellingText(c.root) + (LABEL[style][c.kind] ?? c.kind);
  return c.bass ? `${base}/${spellingText(c.bass)}` : base;
}

/** Parse a typed chord symbol ("Am7", "F/C", "Bbmaj7", "C–7"). Returns null when not understood. */
export function parseChord(text: string): ChordSymbol | null {
  const t = text.trim().replace(/♯/g, '#').replace(/♭/g, 'b');
  const m = /^([A-Ga-g])([#b]?)(.*?)(?:\/([A-Ga-g])([#b]?))?$/.exec(t);
  if (!m) return null;
  const root: Spelling = { step: m[1].toUpperCase(), alter: m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0, octave: 3 };
  const suffix = m[3].replace('−', '–').replace('-', '–');
  let kind: string | undefined;
  for (const style of ['standard', 'jazz'] as const) {
    for (const [k, label] of Object.entries(LABEL[style])) if (label === suffix) kind = kind ?? k;
  }
  const aliases: Record<string, string> = { M: 'maj', maj: 'maj', min: 'min', mi: 'min', M7: 'maj7', ma7: 'maj7', m7b5: 'm7b5', ø: 'm7b5', o: 'dim', o7: 'dim7', '+': 'aug', sus: 'sus4', dom7: '7' };
  kind = kind ?? aliases[suffix];
  if (!kind) return null;
  const bass = m[4] ? { step: m[4].toUpperCase(), alter: m[5] === '#' ? 1 : m[5] === 'b' ? -1 : 0, octave: 2 } : undefined;
  return { root, kind, bass };
}

export interface SoundingNote {
  pitch: number;
  start: number;
  end: number;
  /** weight multiplier (strong beat / short off-beat) */
  w: number;
}

interface Match {
  root: number;
  kind: string;
  score: number;
  size: number;
}

function bestChord(hist: number[], bassPc: number | null, key: KeySig): Match | null {
  const total = hist.reduce((s, x) => s + x, 0);
  if (total <= 0) return null;
  const h = hist.map((x) => x / total);
  const scale = new Set<number>();
  const ka = keyAlters(key.fifths);
  [0, 2, 4, 5, 7, 9, 11].forEach((pc, i) => scale.add((pc + ka[i] + 12) % 12));
  const all: Match[] = [];
  for (let root = 0; root < 12; root++) {
    for (const t of TEMPLATES) {
      const set = new Set(t.pcs.map((p) => (p + root) % 12));
      let inside = 0;
      let missing = 0;
      for (let pc = 0; pc < 12; pc++) if (set.has(pc)) inside += h[pc];
      for (const pc of set) if (h[pc] < 0.04) missing++;
      // root and third/fifth must be there
      if (h[root] < 0.04) missing += 1;
      const score = inside - 0.6 * (1 - inside) - 0.18 * missing;
      all.push({ root, kind: t.kind, score, size: t.pcs.length });
    }
  }
  all.sort((a, b) => b.score - a.score);
  const top = all[0].score;
  const near = all.filter((m) => m.score >= top - 0.05);
  const fitsKey = (m: Match) => TEMPLATES.find((t) => t.kind === m.kind)!.pcs.every((p) => scale.has((p + m.root) % 12));
  near.sort(
    (a, b) =>
      a.size - b.size ||
      Number(b.root === bassPc) - Number(a.root === bassPc) ||
      Number(fitsKey(b)) - Number(fitsKey(a)) ||
      b.score - a.score,
  );
  return near[0];
}

export interface ChordResult {
  start: number;
  symbol: ChordSymbol;
}

/**
 * Recognise chords bar by bar. Tries whole bar, half bars and single beats; picks the split with the best fit
 * minus a penalty per chord change. Returns symbols only where the chord changes.
 */
export function recogniseChords(
  allNotes: SoundingNote[],
  bars: { start: number; length: number; beat: number }[],
  key: KeySig,
): ChordResult[] {
  const out: ChordResult[] = [];
  let prev = '';
  const CHANGE_PENALTY = 0.12;
  for (const bar of bars) {
    const notes = allNotes.filter((n) => n.end > bar.start && n.start < bar.start + bar.length);
    const splits: number[][] = [[bar.length]];
    if (bar.length % 2 === 0 && bar.length / 2 >= bar.beat) splits.push([bar.length / 2, bar.length / 2]);
    const nb = Math.round(bar.length / bar.beat);
    if (nb > 2) splits.push(Array(nb).fill(bar.beat));
    let best: { score: number; segs: { start: number; m: Match | null; bass: number | null }[] } | null = null;
    for (const split of splits) {
      let s = bar.start;
      let score = 0;
      let changes = 0;
      let last = '';
      const segs: { start: number; m: Match | null; bass: number | null }[] = [];
      for (const len of split) {
        const e = s + len;
        const hist = new Array(12).fill(0);
        let bass: number | null = null;
        let lowestAtStart = Infinity;
        let lowestAny = Infinity;
        for (const n of notes) {
          const o = Math.min(e, n.end) - Math.max(s, n.start);
          if (o <= 0) continue;
          hist[n.pitch % 12] += o * n.w;
          if (n.start <= s + 1) lowestAtStart = Math.min(lowestAtStart, n.pitch);
          lowestAny = Math.min(lowestAny, n.pitch);
        }
        const low = lowestAtStart < Infinity ? lowestAtStart : lowestAny;
        bass = low < Infinity ? low % 12 : null;
        // Only real harmony: at some moment at least 3 different pitch classes sound together.
        let poly = 0;
        for (const a of notes) {
          if (a.start < s - 1 || a.start >= e) continue;
          const pcs = new Set<number>();
          for (const n of notes) if (n.start <= a.start && n.end > a.start) pcs.add(n.pitch % 12);
          poly = Math.max(poly, pcs.size);
          if (poly >= 3) break;
        }
        if (poly < 3) for (const n of notes) {
          if (!(n.start < s && n.end > s)) continue;
          const pcs = new Set<number>();
          for (const x of notes) if (x.start <= s && x.end > s) pcs.add(x.pitch % 12);
          poly = Math.max(poly, pcs.size);
          break;
        }
        const m = poly >= 3 ? bestChord(hist, bass, key) : null;
        if (m) {
          score += m.score * (len / bar.length);
          const id = `${m.root}${m.kind}`;
          if (last && id !== last) changes++;
          last = id;
        }
        segs.push({ start: s, m, bass });
        s = e;
      }
      score -= changes * CHANGE_PENALTY;
      if (!best || score > best.score + 1e-9) best = { score, segs };
    }
    for (const seg of best!.segs) {
      if (!seg.m) continue;
      const root = spell(seg.m.root + 48, key);
      const sym: ChordSymbol = { root: { ...root, octave: 3 }, kind: seg.m.kind };
      if (seg.bass !== null && seg.bass !== seg.m.root) {
        const tpl = TEMPLATES.find((t) => t.kind === seg.m!.kind)!;
        // slash chord only when the bass is a chord tone or a step from the root, otherwise ignore odd bass notes
        if (tpl.pcs.some((p) => (p + seg.m!.root) % 12 === seg.bass)) sym.bass = { ...spell(seg.bass + 36, key), octave: 2 };
      }
      const id = `${seg.m.root}${seg.m.kind}${sym.bass ? '/' + seg.bass : ''}`;
      if (id !== prev) out.push({ start: seg.start, symbol: sym });
      prev = id;
    }
  }
  return out;
}
