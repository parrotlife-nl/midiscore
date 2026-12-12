/**
 * Transcription pipeline (proposal §6): raw events → notes → ticks → bars → quantized notes → key →
 * per-staff notation. Pure function of (raw recording, channel settings, transcription settings).
 */
import {
  GRID_TICKS,
  barAt,
  beatAt,
  beatTicks,
  buildBars,
  buildTimeline,
  detectKey,
  detectSwing,
  extractNotes,
  isTriplet,
  quantizeOnsets,
  recogniseChords,
  snapToGrid,
  spell,
  ticksToFrac,
  unswing,
  type Bar,
  type BeatGrid,
  type KeyCandidate,
  type KeySig,
  type Meter,
  type RawNote,
  type RawRecording,
  type SoundingNote,
} from '@miditools/core';
import {
  SCHEMA_VERSION,
  newId,
  type ClefName,
  type DrumMapEntry,
  type Event,
  type MeasureInfo,
  type Note,
  type Part,
  type ScoreModel,
  type StaffMeasure,
  type Mark,
} from '../model/score';
import { FALLBACK_DRUM, defaultChannel, type ChannelSettings, type TranscriptionSettings } from '../model/settings';
import { chooseClef, suggestGrandStaff } from './clef';
import { barContext, splitSpan } from './notate';
import { assignBeams } from './beams';
import { graceEvents, graceNotes } from './grace';
import { assignVoices } from './voices';
import { detectTrills } from './trill';

export interface TranscriptionInfo {
  keyCandidates: KeyCandidate[];
  swing: { ratio: number; unit: number } | null;
  meterGuess: Meter | null;
  grandStaff: number[];
  channels: number[];
  /** tick → bar start map, for the editor */
  barStarts: number[];
}

interface ONote {
  pitch: number;
  vel: number;
  raw: RawNote;
  on: number; // unswung raw onset tick
  off: number; // unswung raw off tick
  drum?: DrumMapEntry;
  trill?: boolean;
}

interface Onset {
  at: number;
  notes: ONote[];
  L: number;
  gap: number;
  held: number;
  stacc: boolean;
  firstEventId?: string;
  lastEventId?: string;
  marks: Mark[];
  /** Grace events before this onset, in playing order (§6.10). */
  graces?: ONote[][];
}

const LEVELS = ['pp', 'p', 'mp', 'mf', 'f', 'ff'];

export function transcribe(
  raw: RawRecording,
  channelList: ChannelSettings[],
  settings: TranscriptionSettings,
): { score: ScoreModel; info: TranscriptionInfo } {
  const tl = buildTimeline(raw, settings.bpm);
  const all = extractNotes(raw, tl).filter((n) => n.on >= -240);
  const chSet = new Map(channelList.map((c) => [c.channel, c]));
  const channelsSeen = [...new Set(all.map((n) => n.ch))].sort((a, b) => a - b);
  const chanCfg = (ch: number) => chSet.get(ch) ?? defaultChannel(ch, raw.names?.[ch]);

  const lastRaw = Math.max(1, tl.end, ...all.map((n) => n.off), ...all.map((n) => n.on + 1));
  const meterMap = tl.meterMap.filter((m) => m.at > 0);
  let bars = buildBars(lastRaw + 1920 * 2, settings.meter, meterMap, settings.overrides);

  // Swing (§6.4)
  const swing = settings.swing === 'auto' ? detectSwing(all, bars) : null;
  const uns = (t: number) => (swing ? unswing(t, bars, swing) : t);

  const gridFor = (bi: number) => {
    let g = settings.grid;
    for (const o of settings.overrides) if (o.grid && bi >= o.from && bi <= o.to) g = o.grid;
    return g;
  };

  // ---- per channel: onsets and lengths
  const visible = channelsSeen.filter((ch) => chanCfg(ch).visible);
  // staves: per staff its voices, per voice its onsets.
  const perCh = new Map<number, { onsets: Onset[]; staves: Onset[][][]; beats: BeatGrid[] }>();
  for (const ch of visible) {
    const cfg = chanCfg(ch);
    const chNotes = all.filter((n) => n.ch === ch);
    // Trills merge before quantisation and the hand and voice splits, so they are one long note from the start.
    const { notes: merged, trills } = cfg.drum ? { notes: chNotes, trills: new Set<RawNote>() } : detectTrills(chNotes);
    // Grace notes take no time in the bar, so they are left out of quantisation and its grid choice.
    const graceGroups = cfg.drum ? [] : graceNotes(merged, uns, bars, gridFor);
    const isGrace = new Set(graceGroups.flatMap((g) => g.graces.flat()));
    const notes = merged.filter((n) => !isGrace.has(n));
    const on = notes.map((n) => Math.max(0, uns(n.on)));
    const { q, beats } = quantizeOnsets(on, bars, gridFor);
    const byAt = new Map<number, ONote[]>();
    notes.forEach((n, i) => {
      const o: ONote = { pitch: n.pitch, vel: n.vel, raw: n, on: on[i], off: Math.max(on[i] + 1, uns(n.off)), trill: trills.has(n) || undefined };
      if (cfg.drum) o.drum = cfg.drumMap.find((d) => d.notes.includes(n.pitch)) ?? FALLBACK_DRUM;
      const list = byAt.get(q[i]) ?? [];
      const dup = list.find((x) => (cfg.drum ? x.drum === o.drum : x.pitch === o.pitch));
      if (dup) {
        dup.vel = Math.max(dup.vel, o.vel);
        dup.off = Math.max(dup.off, o.off);
        dup.trill ||= o.trill;
      } else list.push(o);
      byAt.set(q[i], list);
    });
    const chords: Onset[] = [...byAt.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([at, ns]) => ({ at, notes: ns.sort((a, b) => a.pitch - b.pitch), L: 0, gap: 0, held: 0, stacc: false, marks: [] }));
    for (const g of graceGroups) {
      const at = q[notes.indexOf(g.main)];
      const chord = chords.find((c) => c.at === at)!;
      chord.graces = g.graces.map((ns) => ns.map((n) => ({ pitch: n.pitch, vel: n.vel, raw: n, on: uns(n.on), off: uns(n.off) })).sort((a, b) => a.pitch - b.pitch));
    }
    const lengths = (onsets: Onset[]) => {
      for (let i = 0; i < onsets.length; i++) {
        const o = onsets[i];
        const next = i + 1 < onsets.length ? onsets[i + 1].at : Infinity;
        const bar = bars[barAt(bars, o.at)];
        const barEnd = bar.start + bar.length;
        const G = Math.min(next, barEnd) - o.at;
        const held = Math.max(...o.notes.map((n) => n.off - n.on));
        const g = GRID_TICKS[beatAt(beats, o.at).grid];
        o.gap = G;
        o.held = held;
        if (cfg.drum) {
          o.L = G > 960 ? 480 : G;
          continue;
        }
        const B = beatTicks(bar.meter);
        if (held >= G - g / 2) {
          if (next <= barEnd) o.L = next - o.at;
          else {
            const endQ = snapToGrid(beats, o.at + held);
            const Lq = Math.max(g, endQ - o.at);
            o.L = Lq >= next - o.at - 120 ? next - o.at : Math.max(G, Lq);
            if (!Number.isFinite(o.L)) o.L = Math.max(G, Lq);
          }
        } else if (G <= B && held >= settings.fillRatio * G) {
          o.L = G;
          o.stacc = held < settings.staccatoRatio * G && G >= 240;
        } else if (G > B && held >= settings.staccatoRatio * G) {
          o.L = G;
        } else {
          const endQ = snapToGrid(beats, o.at + held);
          o.L = Math.min(G, Math.max(g, endQ - o.at));
        }
      }
    };
    // A grand staff splits before the length rule, so a held note in one hand is not cut by the other hand's onset.
    // Voices split before the length rule too, so a held lower line is not cut by the upper line's onsets.
    const hands = !cfg.drum && cfg.grandStaff ? splitHands(chords) : [chords];
    const staves = hands.map((h) => (!cfg.drum && cfg.twoVoices ? splitVoices(h, (t) => bars[barAt(bars, t)].start) : [h]));
    staves.flat().forEach(lengths);
    const onsets = staves.flat(2).sort((a, b) => a.at - b.at);
    perCh.set(ch, { onsets, staves, beats });
  }

  // ---- trim bars after the last sounding note
  let lastTick = 1;
  for (const { onsets } of perCh.values()) for (const o of onsets) lastTick = Math.max(lastTick, o.at + o.L);
  const lastBar = barAt(bars, lastTick - 1);
  bars = bars.slice(0, lastBar + 1);

  // ---- key (§6.8)
  const hist = new Array(12).fill(0);
  for (const [ch, { onsets }] of perCh) {
    if (chanCfg(ch).drum) continue;
    for (const o of onsets) for (const n of o.notes) hist[n.pitch % 12] += o.L;
  }
  const keyCandidates = detectKey(hist);
  const fileKey = tl.keyMap.find((k) => k.at <= 0);
  const key: KeySig = settings.key ?? (fileKey ? { fifths: fileKey.fifths, mode: fileKey.mode } : { fifths: keyCandidates[0].fifths, mode: keyCandidates[0].mode });

  // ---- parts
  const order = [...visible].sort((a, b) => {
    const ca = chanCfg(a);
    const cb = chanCfg(b);
    if (ca.order !== cb.order) return ca.order - cb.order;
    return 0;
  });
  const parts: Part[] = [];
  const grandStaff: number[] = [];
  const chordNotes: SoundingNote[] = [];
  for (const ch of order) {
    const cfg = chanCfg(ch);
    const { onsets, staves, beats } = perCh.get(ch)!;
    const part = buildPart(ch, cfg, onsets, staves, beats, bars, key, settings);
    parts.push(part);
    const pitches = onsets.flatMap((o) => o.notes.map((n) => n.pitch));
    if (!cfg.drum && !cfg.grandStaff && suggestGrandStaff(pitches)) grandStaff.push(ch);
    if (!cfg.drum && cfg.useForChords) {
      for (const o of onsets) {
        const bar = bars[barAt(bars, o.at)];
        const B = beatTicks(bar.meter);
        const onBeat = (o.at - bar.start) % B === 0;
        const w = onBeat ? 1.5 : o.L <= 240 ? 0.5 : 1;
        for (const n of o.notes) chordNotes.push({ pitch: n.pitch, start: o.at, end: o.at + o.L, w });
      }
    }
  }

  // ---- measures
  const measures: MeasureInfo[] = bars.map((b, i) => {
    const m: MeasureInfo = { meter: b.meter };
    const grids = new Set<string>();
    for (const { beats } of perCh.values()) for (const bt of beats) if (bt.start >= b.start && bt.start < b.start + b.length) grids.add(bt.grid);
    m.grid = [...grids].find(isTriplet) ?? (grids.has('32') ? '32' : '16');
    if (i === 0) m.key = key;
    return m;
  });
  let curTempo = -1;
  for (let i = 0; i < bars.length; i++) {
    let bpm = tl.tempoMap[0]?.bpm ?? settings.bpm;
    for (const t of tl.tempoMap) if (t.at <= bars[i].start + 1) bpm = t.bpm;
    if (bpm !== curTempo) {
      measures[i].tempo = bpm;
      curTempo = bpm;
    }
  }
  if (measures.length) measures[measures.length - 1].barline = 'end';

  // ---- chord symbols (§6.11)
  const harmony: ScoreModel['harmony'] = [];
  if (settings.chordSymbols && chordNotes.length) {
    const res = recogniseChords(
      chordNotes,
      bars.map((b) => ({ start: b.start, length: b.length, beat: beatTicks(b.meter) })),
      key,
    );
    for (const r of res) {
      const bi = barAt(bars, r.start);
      harmony.push({ measure: bi, at: ticksToFrac(r.start - bars[bi].start), symbol: r.symbol });
    }
  }

  const score: ScoreModel = {
    schemaVersion: SCHEMA_VERSION,
    meta: {
      title: settings.title,
      composer: settings.composer || undefined,
      pageSize: settings.pageSize,
      chordStyle: settings.chordStyle,
      swing: swing ? swing.ratio : undefined,
    },
    measures,
    parts,
    harmony,
  };
  assignBeams(score);
  return {
    score,
    info: {
      keyCandidates,
      swing,
      meterGuess: guessMeter(all, chSet, uns),
      grandStaff,
      channels: channelsSeen,
      barStarts: bars.map((b) => b.start),
    },
  };
}

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

/** Split point of a grand staff: middle C goes to the upper staff. */
export const GRAND_STAFF_SPLIT = 60;
/** Widest chord (semitones) one hand plays, kept on one staff when it straddles the split. */
const HAND_SPAN = 12;

/**
 * Grand staff (proposal §6.9): notes from middle C up go to the upper staff, lower notes to the lower staff. A chord
 * that straddles middle C but fits one hand stays together, on the staff of its average pitch.
 */
function splitHands(chords: Onset[]): [Onset[], Onset[]] {
  const upper: Onset[] = [];
  const lower: Onset[] = [];
  const add = (list: Onset[], o: Onset, notes: ONote[]) => {
    if (!notes.length) return;
    // Grace notes go with the hand holding the main-note pitch nearest to them.
    const g = o.graces?.at(-1)?.[0].pitch ?? 0;
    const nearest = o.notes.reduce((best, n) => (Math.abs(n.pitch - g) < Math.abs(best.pitch - g) ? n : best));
    const graces = o.graces && notes.includes(nearest) ? o.graces : undefined;
    list.push({ ...o, notes, marks: [], graces });
  };
  for (const o of chords) {
    const lo = o.notes[0].pitch;
    const hi = o.notes[o.notes.length - 1].pitch;
    if (lo < GRAND_STAFF_SPLIT && hi >= GRAND_STAFF_SPLIT && hi - lo <= HAND_SPAN) {
      const mean = o.notes.reduce((sum, n) => sum + n.pitch, 0) / o.notes.length;
      add(mean >= GRAND_STAFF_SPLIT ? upper : lower, o, o.notes);
      continue;
    }
    add(upper, o, o.notes.filter((n) => n.pitch >= GRAND_STAFF_SPLIT));
    add(lower, o, o.notes.filter((n) => n.pitch < GRAND_STAFF_SPLIT));
  }
  return [upper, lower];
}

/** Two voices on one staff (see assignVoices); the lower voice is left out when it holds no note. */
function splitVoices(onsets: Onset[], barStartOf: (tick: number) => number): Onset[][] {
  const voice = assignVoices(
    onsets.map((o) => ({ at: o.at, notes: o.notes })),
    barStartOf,
  );
  const out: Onset[][] = [[], []];
  onsets.forEach((o, i) => {
    // Grace notes go with the voice holding the main-note pitch nearest to them, as with the hands of a grand staff.
    const g = o.graces?.at(-1)?.[0].pitch ?? 0;
    const nearest = o.notes.reduce((b, n, k) => (Math.abs(n.pitch - g) < Math.abs(o.notes[b].pitch - g) ? k : b), 0);
    for (const v of [0, 1] as const) {
      const notes = o.notes.filter((_, k) => voice[i][k] === v);
      const graces = o.graces && voice[i][nearest] === v ? o.graces : undefined;
      if (notes.length) out[v].push({ ...o, notes, marks: [], graces });
    }
  });
  return out[1].length ? out : [out[0]];
}

function drumSpelling(pos: number) {
  const idx = 2 + pos; // bottom line = E4
  return { step: 'CDEFGAB'[((idx % 7) + 7) % 7], alter: 0, octave: 4 + Math.floor(idx / 7) };
}

function buildPart(
  ch: number,
  cfg: ChannelSettings,
  onsets: Onset[],
  staffOnsets: Onset[][][],
  beats: BeatGrid[],
  bars: Bar[],
  key: KeySig,
  settings: TranscriptionSettings,
): Part {
  const drum = cfg.drum;
  // ---- articulations (§6.10)
  const vels = onsets.map((o) => Math.max(...o.notes.map((n) => n.vel)));
  const med = median(vels);
  const accentAt = Math.max(settings.accentMin, med + settings.accentOverMedian);
  const staccShare = onsets.length ? onsets.filter((o) => o.stacc).length / onsets.length : 0;
  const useStacc = !drum && cfg.articulations && staccShare <= settings.staccatoMaxShare;
  const mostlyStacc = staccShare > 0.5;
  onsets.forEach((o, i) => {
    if (!drum && o.notes.some((n) => n.trill)) o.marks.push('trill');
    if (!cfg.articulations) return;
    if (vels[i] >= accentAt) o.marks.push('accent');
    if (useStacc && o.stacc) o.marks.push('staccato');
    if (!drum && mostlyStacc && !o.stacc && o.held >= 0.95 * o.gap && o.L === o.gap) o.marks.push('tenuto');
    if (drum && o.notes.some((n) => n.drum?.open)) o.marks.push('open');
  });

  /** One voice's events per bar from its onsets; `empty` marks a bar where the voice has no note. */
  const buildVoice = (onsets: Onset[]): { events: Event[]; empty: boolean }[] => {
    // ---- spelling direction per note: only a stepwise line (up to a whole tone) decides G♯→A versus A♭→G; after a
    // leap the key's default spelling is used.
    const dirOf = (i: number, p: number) => {
      const nx = onsets[i + 1]?.notes;
      if (nx?.length) {
        const near = nx.reduce((b, n) => (Math.abs(n.pitch - p) < Math.abs(b - p) ? n.pitch : b), nx[0].pitch);
        if (near !== p && Math.abs(near - p) <= 2) return Math.sign(near - p);
      }
      const pv = onsets[i - 1]?.notes;
      if (pv?.length) {
        const near = pv.reduce((b, n) => (Math.abs(n.pitch - p) < Math.abs(b - p) ? n.pitch : b), pv[0].pitch);
        if (near !== p && Math.abs(near - p) <= 2) return Math.sign(p - near);
      }
      return 0;
    };

    const measures = bars.map(() => ({ events: [] as Event[], empty: false }));
    type Seg = { start: number; end: number; onset: number; first: boolean; tieOut: boolean };
    const segs: Seg[][] = bars.map(() => []);
    onsets.forEach((o, oi) => {
      let s = o.at;
      const e = o.at + o.L;
      while (s < e) {
        const bi = barAt(bars, s);
        const bar = bars[bi];
        const bEnd = bar.start + bar.length;
        const segEnd = Math.min(e, bEnd);
        segs[bi].push({ start: s - bar.start, end: segEnd - bar.start, onset: oi, first: s === o.at, tieOut: segEnd < e && !drum });
        if (drum) break;
        s = segEnd;
      }
    });

    const mkNotes = (o: Onset, oi: number): Note[] =>
      o.notes.map((n) => {
        if (drum) {
          const d = n.drum ?? FALLBACK_DRUM;
          return {
            id: newId('m'),
            pitch: n.pitch,
            vel: n.vel,
            spelling: drumSpelling(d.position),
            head: d.head,
            ghost: cfg.articulations && n.vel < settings.ghostBelow ? true : undefined,
          };
        }
        return { id: newId('m'), pitch: n.pitch, vel: n.vel, spelling: spell(n.pitch, key, dirOf(oi, n.pitch)) };
      });

    bars.forEach((bar, bi) => {
      const ctx = barContext(bar.meter, bar.length, bar.start, beats);
      const evs: Event[] = measures[bi].events;
      const list = segs[bi].sort((a, b) => a.start - b.start);
      if (!list.length) {
        measures[bi].empty = true;
        evs.push({ id: newId('r'), kind: 'rest', at: { n: 0, d: 1 }, dur: { base: 1, dots: 0 }, marks: [], measureRest: true });
        return;
      }
      const pushRests = (a: number, b: number) => {
        for (const p of splitSpan(ctx, a, b, 'rest')) evs.push({ id: newId('r'), kind: 'rest', at: ticksToFrac(p.at), dur: p.dur, marks: [] });
      };
      let p = 0;
      let carryNotes: Note[] | null = null;
      for (const sg of list) {
        if (sg.start > p) pushRests(p, sg.start);
        const o = onsets[sg.onset];
        const pieces = splitSpan(ctx, sg.start, sg.end, 'note', drum);
        const use = drum ? pieces.slice(0, 1) : pieces;
        const base: Note[] = sg.first ? mkNotes(o, sg.onset) : (carryNotes ?? mkNotes(o, sg.onset));
        if (sg.first && o.graces) evs.push(...graceEvents(o.graces, base, sg.start, key));
        use.forEach((pc, k) => {
          const last = k === use.length - 1;
          const notes = base.map((n) => ({ ...n, id: k === 0 && sg.first ? n.id : newId('m'), tieToNext: drum ? undefined : last ? sg.tieOut || undefined : true }));
          const ev: Event = {
            id: newId('n'),
            kind: 'note',
            at: ticksToFrac(pc.at),
            dur: pc.dur,
            marks: sg.first && k === 0 ? [...o.marks] : [],
            notes,
            source: sg.first && k === 0 ? { tOn: o.notes[0].raw.tOn, tOff: o.notes[0].raw.tOff } : undefined,
          };
          evs.push(ev);
          if (sg.first && k === 0) o.firstEventId = ev.id;
          o.lastEventId = ev.id;
        });
        carryNotes = base;
        const used = drum ? use[0].at + use[0].len : sg.end;
        if (drum && used < sg.end) pushRests(used, sg.end);
        p = sg.end;
      }
      if (p < bar.length) pushRests(p, bar.length);
    });

    // ---- slurs: consecutive overlapping notes (§6.10)
    if (!drum && cfg.articulations) {
      let runStart = -1;
      for (let i = 0; i + 1 < onsets.length; i++) {
        const overlap = Math.max(...onsets[i].notes.map((n) => n.off)) > onsets[i + 1].notes[0].on + 10 && onsets[i].notes.length === 1;
        if (overlap && runStart < 0) runStart = i;
        if ((!overlap || i + 2 === onsets.length) && runStart >= 0) {
          const end = overlap ? i + 1 : i;
          if (end > runStart) {
            const sid = newId('s');
            const all = measures.flatMap((m) => m.events);
            const a = all.find((e) => e.id === onsets[runStart].firstEventId);
            const b = all.find((e) => e.id === onsets[end].lastEventId);
            if (a && b && a !== b) {
              (a.slurs ??= []).push(`s:${sid}`);
              (b.slurs ??= []).push(`e:${sid}`);
            }
          }
          runStart = -1;
        }
      }
    }
    return measures;
  };
  /**
   * One staff's bars from its voices (a grand staff has one voice list per hand). A bar where the lower voice has no
   * note shows the upper voice alone.
   */
  const buildStaff = (voiceOnsets: Onset[][]): StaffMeasure[] => {
    const voices = voiceOnsets.map(buildVoice);
    return bars.map((_, bi) => ({ voices: voices.filter((v, vi) => vi === 0 || !v[bi].empty).map((v) => ({ events: v[bi].events })) }));
  };
  const staves = staffOnsets.map(buildStaff);
  // Dynamics and hairpins describe the whole part, so they go on its first staff.
  const measures = staves[0];

  // ---- dynamics (§6.10): per bar median velocity → level; mark changes lasting ≥ 2 bars
  if (cfg.dynamics) {
    const level = (v: number) => {
      let i = 0;
      while (i < settings.dynamicsLevels.length && v >= settings.dynamicsLevels[i]) i++;
      return i;
    };
    const barLevel: (number | null)[] = bars.map((bar) => {
      const vs = onsets.filter((o) => o.at >= bar.start && o.at < bar.start + bar.length).map((o) => Math.max(...o.notes.map((n) => n.vel)));
      return vs.length ? level(median(vs)) : null;
    });
    const marks: { bar: number; level: number }[] = [];
    let cur: number | null = null;
    for (let i = 0; i < bars.length; i++) {
      const l = barLevel[i];
      if (l === null) continue;
      if (cur === null) {
        marks.push({ bar: i, level: l });
        cur = l;
        continue;
      }
      if (l !== cur) {
        let nextL: number | null = null;
        for (let j = i + 1; j < bars.length; j++) if (barLevel[j] !== null) { nextL = barLevel[j]; break; }
        if (nextL === l) {
          marks.push({ bar: i, level: l });
          cur = l;
        }
      }
    }
    if (marks.length > 1) {
      for (const mk of marks) {
        const first = measures[mk.bar].voices[0].events.find((e) => e.kind === 'note');
        (measures[mk.bar].dynamics ??= []).push({ at: first ? first.at : { n: 0, d: 1 }, mark: LEVELS[mk.level] });
      }
    }
  }

  // ---- hairpins: steady rise/fall over ≥ 4 notes and ≥ 20 velocity points (melodic only)
  if (cfg.dynamics && !drum && onsets.length >= 4) {
    let i = 0;
    while (i < onsets.length - 3) {
      for (const dirSign of [1, -1]) {
        let j = i;
        let strict = 0;
        while (j + 1 < onsets.length && (vels[j + 1] - vels[j]) * dirSign >= 0) {
          if (vels[j + 1] !== vels[j]) strict++;
          j++;
        }
        if (j - i >= 3 && strict >= 3 && Math.abs(vels[j] - vels[i]) >= 20) {
          const a = onsets[i];
          const b = onsets[j];
          const ba = barAt(bars, a.at);
          const bb = barAt(bars, b.at);
          (measures[ba].hairpins ??= []).push({
            at: ticksToFrac(a.at - bars[ba].start),
            form: dirSign > 0 ? 'cres' : 'dim',
            endMeasure: bb,
            endAt: ticksToFrac(b.at - bars[bb].start),
          });
          i = j;
          break;
        }
      }
      i++;
    }
  }

  const pitches = onsets.flatMap((o) => o.notes.map((n) => n.pitch));
  const clefs: ClefName[] = drum ? ['perc'] : staves.length === 2 ? ['treble', 'bass'] : [cfg.clef ?? chooseClef(pitches)];
  return {
    id: `p${ch + 1}`,
    name: cfg.name,
    abbr: cfg.abbr,
    channel: ch,
    drum,
    drumMap: drum ? cfg.drumMap : undefined,
    staves: staves.map((measures, i) => ({ id: `p${ch + 1}s${i + 1}`, clefs: [{ measure: 0, at: { n: 0, d: 1 }, clef: clefs[i] }], measures })),
  };
}

/** Time signature guess (§6.3): which meter's strong beats the kick/bass/accents line up with, and repetition at the bar length. */
function guessMeter(notes: RawNote[], chSet: Map<number, ChannelSettings>, uns: (t: number) => number): Meter | null {
  if (notes.length < 16) return null;
  const isDrum = (ch: number) => chSet.get(ch)?.drum ?? ch === 9;
  const melodic = notes.filter((n) => !isDrum(n.ch));
  const lowCh = melodic.length ? [...melodic].sort((a, b) => a.pitch - b.pitch)[0].ch : -1;
  const velMed = median(notes.map((n) => n.vel));
  const pts: { t: number; w: number }[] = [];
  for (const n of notes) {
    let w = 0;
    if (isDrum(n.ch) && (n.pitch === 35 || n.pitch === 36)) w += 3;
    if (n.ch === lowCh) w += 1;
    if (n.vel > velMed + 10) w += 1;
    if (w) pts.push({ t: Math.round(uns(n.on) / 120) * 120, w });
  }
  if (pts.length < 8) return null;
  const cands: { meter: Meter; len: number; strong: Record<number, number> }[] = [
    { meter: { count: 4, unit: 4 }, len: 1920, strong: { 0: 1, 960: 0.6, 480: 0.25, 1440: 0.25 } },
    { meter: { count: 3, unit: 4 }, len: 1440, strong: { 0: 1, 480: 0.25, 960: 0.25 } },
    { meter: { count: 6, unit: 8 }, len: 1440, strong: { 0: 1, 720: 0.6 } },
  ];
  const total = pts.reduce((s, p) => s + p.w, 0);
  const maxT = Math.max(...pts.map((p) => p.t));
  const bins = new Map<number, number>();
  for (const p of pts) bins.set(p.t, (bins.get(p.t) ?? 0) + p.w);
  const scored = cands.map((c) => {
    let align = 0;
    for (const p of pts) align += p.w * (c.strong[((p.t % c.len) + c.len) % c.len] ?? 0);
    let same = 0;
    let cnt = 0;
    for (const [t, w] of bins) {
      if (t + c.len > maxT) continue;
      cnt += w;
      same += Math.min(w, bins.get(t + c.len) ?? 0);
    }
    return { meter: c.meter, score: align / total + (cnt ? same / cnt : 0) * 0.5 };
  });
  scored.sort((a, b) => b.score - a.score);
  if (scored[0].score >= scored[1].score + 0.15) return scored[0].meter;
  return null;
}
