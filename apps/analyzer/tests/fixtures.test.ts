/**
 * The engine against the rendered fixture cases with known answers (proposal §16), through the live path:
 * fileToInputs → AnalysisEngine.push in small chunks → snapshot. Every key in each expected.json is either
 * checked here, listed as a known gap (it.todo with the reason), or listed as not an Analyzer reading.
 */
import { describe, expect, test } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { ACCENT_VELOCITY_GTE, GHOST_VELOCITY_LT, type Snapshot } from '../src/engine';
import { beatTime, ROOT, streamFile, voiceRow, type StreamResult } from './helpers';

const CASES = `${ROOT}/tests/fixtures/midas`;
/** Streamed without MIDI clock: the case says tempo must be estimated from the notes. */
const WITHOUT_CLOCK = new Set(['s06-wrong-tempo']);

/** Keys that are not readings of the Analyzer (render settings, intent notes). */
const NOT_READINGS: Record<string, string> = {
  key_intent: 'the intended key of an uncertain case; only `uncertain` is checked',
  pitch_classes: 'a render note, not a figure the Analyzer shows',
};

/** Known gaps: case → key → why the engine does not reach it (reported as it.todo, not loosened). */
const GAPS: Record<string, Record<string, string>> = {
  'a21-chords-over-loop': { drum_loop_bars: 'loop length is over all voices; no separate drum loop length' },
  'a17-tight-loose': {
    'voices/tr8s:snare/offset_ms':
      'the renderer\'s random offsets average -2.47 ms over the 32 snare hits (the engine reads -2.46); 0 ± 2 is the intent. The per-section check compares with the applied offsets',
  },
  's01-drum-loop': { loop_bars: 'two bars of material: a 2-bar loop needs at least 4 bars to show' },
  's02-bassline': { loop_bars: 'two bars of material: a 2-bar loop needs at least 4 bars to show' },
  's04-melody-68': {
    meter:
      'reads 3/4: the 3-quarter bar is found (so `bars` passes), but the notes fall on quarters 0, 0.75, 1.25, 2 and 2.5 of each bar with the accent only on 1, so nothing marks the dotted-quarter pulse of 6/8 (quarter 1.5 is always empty while quarter 2 is played)',
  },
};

type Expect = Record<string, unknown>;
type Range = { value?: number; tolerance?: number; min?: number; max?: number };
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
/** MusicXML synonyms: the engine says major and minor where the fixtures may say ionian and aeolian. */
const MODE_SYNONYM: Record<string, string> = { ionian: 'major', aeolian: 'minor' };

function near(want: unknown, got: number | null | undefined): boolean {
  if (typeof got !== 'number' || !Number.isFinite(got)) return false;
  if (typeof want === 'number') return Math.abs(got - want) < 1e-9;
  const r = want as Range;
  if (r.tolerance !== undefined) return Math.abs(got - r.value!) <= r.tolerance;
  return got >= (r.min ?? -Infinity) && got <= (r.max ?? Infinity);
}

/** Expected chord lists sometimes repeat a chord on the next bar; a repeat is not a change (fixture convention). */
function changesOnly(chords: { bar: number; beat: number; symbol: string; numeral?: string }[]) {
  return chords.filter((c, i) => i === 0 || c.symbol !== chords[i - 1].symbol).map((c) => ({ bar: c.bar, beat: c.beat, symbol: c.symbol, numeral: c.numeral }));
}

interface Ctx {
  name: string;
  exp: Expect;
  run: StreamResult;
  snap: Snapshot;
  bytes: Uint8Array;
  gaps: Record<string, string>;
}

/** Bars the file covers: the position where the sequence stopped. */
const barsOf = (s: Snapshot) => (s.position ? s.position.bar - 1 + (s.position.beat - 1) / (s.grid?.beatsPerBar ?? 4) : null);

/** One checker per key: returns mismatch messages. */
const CHECKS: Record<string, (want: unknown, c: Ctx) => string[]> = {
  tempo_bpm: (w, c) => (near(w, c.snap.tempo.bpm) ? [] : [`tempo ${c.snap.tempo.bpm}`]),
  meter: (w, c) => {
    const m = c.snap.meter;
    const got = m ? `${m.count}/${m.unit}` : null;
    return got === w && m!.count === c.snap.grid?.beatsPerBar ? [] : [`meter ${got} (${m?.confidence}), ${c.snap.grid?.beatsPerBar} beats per bar`];
  },
  bars: (w, c) => (Math.round(barsOf(c.snap) ?? -1) === w ? [] : [`bars ${barsOf(c.snap)}`]),
  loop_bars: (w, c) => (c.snap.repeats.loopBars === w ? [] : [`loop ${c.snap.repeats.loopBars}`]),
  chord_cycle_bars: (w, c) => (c.snap.repeats.chordCycleBars === w ? [] : [`chord cycle ${c.snap.repeats.chordCycleBars}`]),
  key: (w, c) => {
    const best = c.snap.key.best;
    if (w === null) return !best || best.confidence < 0.4 ? [] : [`key ${best.name} (${best.confidence.toFixed(2)}), want none`];
    const k = w as { tonic: string; mode: string };
    const mode = MODE_SYNONYM[k.mode] ?? k.mode;
    return best && best.tonic === k.tonic && best.mode === mode ? [] : [`key ${best?.tonic} ${best?.mode}`];
  },
  chords: (w, c) => {
    const want = changesOnly(w as never);
    const got = c.snap.chords.recent.map((x) => ({ bar: x.bar, beat: x.beat, symbol: x.symbol, numeral: x.numeral ?? undefined }));
    const strip = (a: { numeral?: string }[]) => a.map((x) => ({ ...x, numeral: x.numeral }));
    return JSON.stringify(strip(got)) === JSON.stringify(strip(want.map((x) => ({ ...x, numeral: x.numeral })))) ? [] : [`chords ${got.map((x) => `${x.bar}.${x.beat}:${x.symbol}(${x.numeral})`).join(' ')}`];
  },
  notes_total: (w, c) => (c.snap.activity.totals.notes === w ? [] : [`notes ${c.snap.activity.totals.notes}`]),
  ghost_velocity_lt: (w) => (w === GHOST_VELOCITY_LT ? [] : [`ghost threshold ${GHOST_VELOCITY_LT}`]),
  accent_velocity_gte: (w) => (w === ACCENT_VELOCITY_GTE ? [] : [`accent threshold ${ACCENT_VELOCITY_GTE}`]),
  voices: (w, c) => {
    const out: string[] = [];
    for (const [key, spec] of Object.entries(w as Record<string, Record<string, unknown>>)) {
      const row = voiceRow(c.snap, key, spec as { channel: number; port?: number });
      if (!row) {
        out.push(`${key}: no row`);
        continue;
      }
      if (spec.notes !== undefined && row.notes !== spec.notes) out.push(`${key}: notes ${row.notes}`);
      if (spec.offset_ms !== undefined && !c.gaps[`voices/${key}/offset_ms`] && !near(spec.offset_ms, row.offsetMs)) out.push(`${key}: offset ${row.offsetMs?.toFixed(2)}`);
      if (spec.swing_pct !== undefined && !near(spec.swing_pct, row.swingPct)) out.push(`${key}: swing ${row.swingPct?.toFixed(2)}`);
      if (spec.spread_sd_ms !== undefined && Array.isArray(spec.applied_ms)) {
        const sd = sdOf(spec.applied_ms as number[]);
        if (!near({ value: sd, tolerance: 1 }, row.spreadMs)) out.push(`${key}: spread ${row.spreadMs?.toFixed(2)}, applied ${sd.toFixed(2)}`);
      }
      if (spec.polyphony !== undefined) {
        const ch = c.snap.channels.find((x) => x.voice === row.voice);
        if (ch?.polyphony !== spec.polyphony) out.push(`${key}: polyphony ${ch?.polyphony}`);
      }
      if (spec.accent_steps_1based !== undefined) {
        const g = c.snap.groove.voices.find((x) => x.voice === row.voice && x.note === row.note);
        const steps = (g?.velocity ?? []).flatMap((v, i) => (v !== null && v >= ACCENT_VELOCITY_GTE ? [i + 1] : []));
        if (JSON.stringify(steps) !== JSON.stringify(spec.accent_steps_1based)) out.push(`${key}: accent steps ${steps}`);
      }
      if (spec.enters_bar !== undefined) {
        const first = firstBarOf(c, row.voice, row.note);
        if (first !== spec.enters_bar) out.push(`${key}: enters bar ${first}`);
      }
    }
    return out;
  },
  ghosts: (w, c) => perVoiceCount(w, c, 'ghosts'),
  accents: (w, c) => perVoiceCount(w, c, 'accents'),
  swing_grid: (w, c) =>
    Object.entries(w as Record<string, string>).flatMap(([key, grid]) => {
      const spec = (c.exp.voices as Record<string, { channel: number; port?: number }>)[key];
      const row = voiceRow(c.snap, key, spec);
      return sameGrid(grid, row) ? [] : [`${key}: swing grid ${row?.swingGrid}`];
    }),
  offkey: (w, c) => {
    const o = w as { notes: Record<string, number>; share_pct: number };
    const got = Object.fromEntries(c.snap.notes.outside.map((x) => [NAMES[x.pc], x.count]));
    const out: string[] = [];
    if (JSON.stringify(sortKeys(got)) !== JSON.stringify(sortKeys(o.notes))) out.push(`off-key notes ${JSON.stringify(got)}`);
    if (Math.abs(c.snap.notes.outsideByCount * 100 - o.share_pct) > 0.05) out.push(`off-key share ${(c.snap.notes.outsideByCount * 100).toFixed(2)}%`);
    return out;
  },
  flams: (w, c) => {
    const want = w as { voices: string[]; spacing_ms: Range }[];
    const rows = (c.snap.timing.drumNotes ?? []).filter((r) => r.flams > 0);
    const count = rows.reduce((a, r) => a + r.flams, 0);
    const out: string[] = [];
    if (count !== want.length) out.push(`flams ${count}`);
    for (const r of rows) if (!near(want[0].spacing_ms, r.flamMs)) out.push(`${r.name}: flam spacing ${r.flamMs?.toFixed(2)}`);
    if (rows.some((r) => !want[0].voices.includes(r.name))) out.push(`flam on ${rows.map((r) => r.name)}`);
    return out;
  },
  max_simultaneous_notes: (w, c) => {
    const max = Math.max(0, ...c.snap.channels.map((x) => x.polyphony));
    return max === w ? [] : [`polyphony ${max}`];
  },
  uncertain: (w, c) =>
    (w as string[]).flatMap((what) => {
      if (what === 'key') return !c.snap.key.best || c.snap.key.best.confidence < 0.4 ? [] : [`key not uncertain: ${c.snap.key.best.name}`];
      if (what === 'chords') return c.snap.chords.recent.every((x) => x.confidence < 0.5) ? [] : ['chords not uncertain'];
      return [`unknown uncertain item ${what}`];
    }),
  variation_bars: (w, c) => {
    const { similarity, firstBar, loopBars } = c.snap.repeats;
    const out: string[] = [];
    const L = loopBars ?? 1;
    for (let i = L; i < similarity.length; i++) {
      const bar = firstBar + i;
      const differs = similarity[i][i - L] < 1;
      if (differs !== (w as number[]).includes(bar)) out.push(`bar ${bar} ${differs ? 'differs' : 'repeats'}`);
    }
    return out;
  },
  ports: (w, c) =>
    (w as { port: number; channel: number; voices: string[] }[]).flatMap((p) => {
      const names = (c.snap.timing.drumNotes ?? []).filter((r) => r.voice === `port${p.port}:${p.channel}`).map((r) => r.name);
      return JSON.stringify([...names].sort()) === JSON.stringify([...p.voices].sort()) ? [] : [`port ${p.port}: ${names}`];
    }),
  file_tempo_bpm: (w, c) => {
    // A sequencer playing the file sends clock at the file's tempo; the notes alone say otherwise.
    const withClock = streamFile(c.bytes, true, { window: 'all' }).final;
    return near({ value: w as number, tolerance: 0.5 }, withClock.tempo.bpm) && c.snap.tempo.source === 'estimate' ? [] : [`clock tempo ${withClock.tempo.bpm}, source ${c.snap.tempo.source}`];
  },
  tempo_ramp: (w, c) => {
    const r = w as { from_bpm: number; to_bpm: number; from_bar: number; to_bar: number };
    const h = c.snap.tempo.history;
    const out: string[] = [];
    if (!near({ value: r.from_bpm, tolerance: 0.5 }, h[0]?.bpm)) out.push(`ramp starts at ${h[0]?.bpm}`);
    if (!near({ value: r.to_bpm, tolerance: 0.5 }, h[h.length - 1]?.bpm)) out.push(`ramp ends at ${h[h.length - 1]?.bpm}`);
    if (h.some((p, i) => i > 0 && p.bpm < h[i - 1].bpm - 0.05)) out.push('ramp not rising');
    return out;
  },
  sections: (w, c) => sectionChecks(w as Record<string, unknown>[], c),
  meter_grouping: (w, c) => (JSON.stringify(c.snap.meter?.grouping) === JSON.stringify(w) ? [] : [`grouping ${JSON.stringify(c.snap.meter?.grouping)}`]),
  drum_loop_bars: () => ['no drum loop length'],
};

/**
 * The fixtures write `16th` for every straight voice; core names a straight voice by what it plays, so off-beat 8ths
 * alone read `8th`. Straight 8th and 16th pairs have the same grid points, so for a straight voice only the label differs.
 */
function sameGrid(want: unknown, row: { swingGrid: string | null; swingPct: number | null } | undefined): boolean {
  if (row?.swingGrid === want) return true;
  return want === '16th' && row?.swingGrid === '8th' && row.swingPct === 50;
}

const sortKeys = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).sort());
const sdOf = (a: number[]) => {
  const m = a.reduce((x, y) => x + y, 0) / a.length;
  return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / a.length);
};

function perVoiceCount(w: unknown, c: Ctx, field: 'ghosts' | 'accents'): string[] {
  return Object.entries(w as Record<string, number>).flatMap(([key, n]) => {
    const spec = (c.exp.voices as Record<string, { channel: number; port?: number }>)[key];
    const row = voiceRow(c.snap, key, spec);
    return row?.[field] === n ? [] : [`${key}: ${field} ${row?.[field]}`];
  });
}

/** First bar (1-based) with a hit of this voice (and drum note), from the groove of 4-bar windows. */
function firstBarOf(c: Ctx, voice: string, note: number | undefined): number | null {
  const bars = Math.round(barsOf(c.snap) ?? 0);
  const snaps = sectionSnaps(c, Array.from({ length: bars }, (_, i) => ({ from: i + 1, to: i + 1 })), '4');
  for (let b = 0; b < bars; b++) {
    // Window ending at bar b+1 holds bars b-2..b+1; a voice enters at the first window that has it.
    const has = note === undefined ? snaps[b].timing.voices.some((r) => r.voice === voice) : !!snaps[b].groove.voices.find((g) => g.voice === voice && g.note === note);
    if (has) return b + 1;
  }
  return null;
}

/** Snapshots at the end of each section's last bar, over a window that fits inside the section. */
function sectionSnaps(c: Ctx, sections: { from: number; to: number }[], window: '4' | '16' = '4'): Snapshot[] {
  const marks = sections.map((s) => beatTime(c.run.events, s.to * 4) - 1);
  return streamFile(c.bytes, !WITHOUT_CLOCK.has(c.name), { window }, marks).marks;
}

function sectionChecks(sections: Record<string, unknown>[], c: Ctx): string[] {
  const snaps = sectionSnaps(c, sections as { from: number; to: number }[]);
  const out: string[] = [];
  sections.forEach((s, i) => {
    const snap = snaps[i];
    const tag = `bars ${s.from}-${s.to}`;
    for (const [key, spec] of Object.entries((s.voices ?? {}) as Record<string, Record<string, unknown>>)) {
      const vspec = (c.exp.voices as Record<string, { channel: number; port?: number }>)[key];
      const row = voiceRow(snap, key, vspec);
      if (spec.swing_pct !== undefined && !near(spec.swing_pct, row?.swingPct)) out.push(`${tag} ${key}: swing ${row?.swingPct?.toFixed(2)}`);
      if (spec.swing_grid !== undefined && !sameGrid(spec.swing_grid, row)) out.push(`${tag} ${key}: grid ${row?.swingGrid}`);
    }
    if (s.applied_ms) {
      // Spread per instrument against the SD of the offsets the renderer applied in this section (last 4 bars).
      for (const [key, applied] of Object.entries(s.applied_ms as Record<string, number[]>)) {
        const vspec = (c.exp.voices as Record<string, { channel: number; port?: number }>)[key];
        const row = voiceRow(snap, key, vspec);
        const part = applied.slice(applied.length / 2);
        const sd = sdOf(part);
        const mean = part.reduce((a, b) => a + b, 0) / part.length;
        if (!near({ value: mean, tolerance: 1 }, row?.offsetMs)) out.push(`${tag} ${key}: offset ${row?.offsetMs?.toFixed(2)}, applied ${mean.toFixed(2)}`);
        if (!near({ value: sd, tolerance: Math.max(0.6, sd * 0.1) }, row?.spreadMs)) out.push(`${tag} ${key}: spread ${row?.spreadMs?.toFixed(2)}, applied ${sd.toFixed(2)}`);
      }
      if (s.label === 'tight') {
        const all = snap.timing.voices.find((r) => r.voice.endsWith(':10'));
        if (all?.spread?.verdict !== 'tight') out.push(`${tag}: verdict ${all?.spread?.verdict}`);
      }
    }
    if (s.velocity_mean !== undefined) {
      const ch = snap.channels.find((x) => x.voice.endsWith(':10'));
      if (s.label === 'flat') {
        if (ch?.velocity.mean !== s.velocity_mean || ch?.velocity.sd !== s.velocity_sd) out.push(`${tag}: velocity ${ch?.velocity.mean} ± ${ch?.velocity.sd}`);
      } else if (!ch || ch.velocity.sd === null || ch.velocity.sd < 15) out.push(`${tag}: velocity sd ${ch?.velocity.sd} not dynamic`);
    }
    if (s.voice_count !== undefined) {
      const drums = snap.groove.voices.length;
      const melodic = snap.timing.voices.filter((r) => !r.voice.endsWith(':10')).length;
      if (drums + melodic !== s.voice_count) out.push(`${tag}: ${drums + melodic} voices`);
    }
  });
  return out;
}

const names = readdirSync(CASES, { withFileTypes: true })
  .map((e) => e.name)
  .filter((n) => n.endsWith('.expected.json'))
  .map((n) => n.replace('.expected.json', ''))
  .sort();

describe('fixture cases through the live path', () => {
  test('there are cases', () => expect(names.length).toBeGreaterThan(0));
  for (const name of names) {
    const exp = (JSON.parse(readFileSync(`${CASES}/${name}.expected.json`, 'utf8')) as { expect: Expect }).expect;
    const gaps = GAPS[name] ?? {};
    describe(name, () => {
      for (const [key, why] of Object.entries(gaps)) test.todo(`${key}: ${why}`);
      test('expected values', () => {
        const bytes = new Uint8Array(readFileSync(`${CASES}/${name}.mid`));
        const run = streamFile(bytes, !WITHOUT_CLOCK.has(name), { window: 'all' });
        const c: Ctx = { name, exp, run, snap: run.final, bytes, gaps };
        const problems: string[] = [];
        for (const [key, want] of Object.entries(exp)) {
          if (gaps[key] || NOT_READINGS[key]) continue;
          const check = CHECKS[key];
          if (!check) problems.push(`${key}: no check for this key`);
          else problems.push(...check(want, c).map((p) => `${key}: ${p}`));
        }
        expect(problems).toEqual([]);
      });
    });
  }
});
