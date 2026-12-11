/** Meter detection: bar length, beat unit and grouping from the notes, and the grid that follows it. */
import { describe, expect, test } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { AnalysisEngine, type EngineInput, type Snapshot } from '../src/engine';
import { detectMeter, FOUR_FOUR, type MeterOnset } from '../src/engine/meter';
import { ROOT, stream, streamFile } from './helpers';

const BPM = 120;
const Q = 60000 / BPM;
const CASES = `${ROOT}/tests/fixtures/midas`;

function clock(quarters: number): EngineInput[] {
  const out: EngineInput[] = [{ port: 'seq', t: 0, bytes: [0xfa] }];
  for (let i = 0; i <= quarters * 24; i++) out.push({ port: 'seq', t: (i * Q) / 24, bytes: [0xf8] });
  return out;
}

/** A note at a position in quarters on channel `ch` (10 = drums). */
function note(q: number, pitch: number, vel: number, ch = 1, lenQ = 0.2): EngineInput[] {
  return [
    { port: 'seq', t: q * Q, bytes: [0x90 + ch - 1, pitch, vel] },
    { port: 'seq', t: (q + lenQ) * Q - 1, bytes: [0x80 + ch - 1, pitch, 0] },
  ];
}

/** Bars of `barQ` quarters; `bar(q0)` gives the events of one bar starting at quarter q0. */
function bars(n: number, barQ: number, bar: (q0: number, i: number) => EngineInput[]): EngineInput[] {
  const notes = Array.from({ length: n }, (_, i) => bar(i * barQ, i)).flat();
  // The clock runs until the last note ends, like a file played by a sequencer.
  return [...clock(Math.max(...notes.map((e) => e.t)) / Q), ...notes].sort((a, b) => a.t - b.t);
}

const name = (s: Snapshot) => (s.meter ? `${s.meter.count}/${s.meter.unit}` : null);
const final = (events: EngineInput[]) => stream(events, { window: 'all' }).final;

describe('meter from the notes', () => {
  test('a waltz (bass on 1, chord on 2 and 3) is 3/4, and bars, positions and chords follow', () => {
    const C = [52, 55, 60];
    const G = [50, 55, 59];
    const s = final(
      bars(8, 3, (q0, i) => [
        ...note(q0, i % 2 ? 43 : 36, 100, 2, 0.9),
        ...[1, 2].flatMap((b) => (i % 2 ? G : C).flatMap((p) => note(q0 + b, p, 70, 1, 0.9))),
      ]),
    );
    expect(name(s)).toBe('3/4');
    expect(s.meter!.grouping).toBeNull();
    expect(s.meter!.confidence).toBeGreaterThan(0.5);
    expect(s.grid!.beatsPerBar).toBe(3);
    expect(s.position).toEqual({ bar: 8, beat: 3 });
    expect(s.repeats.loopBars).toBe(2);
    // One chord per bar, on beat 1 (the bass note there completes it) or beat 2.
    expect(s.chords.recent.length).toBe(8);
    expect(s.chords.recent.every((c, i) => c.bar === i + 1 && c.beat <= 2)).toBe(true);
  });

  test('chord changes inside a 3/4 bar keep their beat', () => {
    const C = [48, 52, 55];
    const G = [43, 47, 50];
    const s = final(bars(8, 3, (q0) => [...C.flatMap((p) => note(q0, p, 90, 1, 1.9)), ...G.flatMap((p) => note(q0 + 2, p, 90, 1, 0.9))]));
    expect(name(s)).toBe('3/4');
    expect(s.chords.recent.slice(0, 4).map((c) => `${c.bar}.${c.beat}:${c.symbol}`)).toEqual(['1.1:C', '1.3:G', '2.1:C', '2.3:G']);
  });

  /** Drums in a 12-16th bar: kick on 1, hats on every eighth; accents and the snare say simple or compound. */
  const twelve = (compound: boolean) =>
    bars(8, 3, (q0) => [
      ...note(q0, 36, 110, 10),
      ...note(q0 + (compound ? 1.5 : 2), 38, 100, 10),
      ...[0, 1, 2, 3, 4, 5].flatMap((e) => note(q0 + e / 2, 42, (compound ? e % 3 === 0 : e % 2 === 0) ? 110 : 60, 10)),
    ]);

  test('6/8: accents and snare on the dotted quarters; eighths counted, groove in 12 steps', () => {
    const s = final(twelve(true));
    expect(name(s)).toBe('6/8');
    expect(s.meter!.grouping).toEqual([3, 3]);
    expect(s.grid!.beatsPerBar).toBe(6);
    expect(s.grid!.beatMs).toBeCloseTo(Q / 2, 6);
    expect(s.tempo.bpm!).toBeCloseTo(BPM, 3);
    expect(s.groove.steps).toBe(12);
    expect(s.groove.beats).toEqual([0, 6]);
    const snare = s.groove.voices.find((v) => v.note === 38)!;
    expect(snare.hits.flatMap((h, i) => (h ? [i + 1] : []))).toEqual([7]);
    expect(s.position!.bar).toBe(8);
    expect(s.repeats.loopBars).toBe(1);
  });

  test('3/4: the same bar length with accents and snare on the quarters', () => {
    const s = final(twelve(false));
    expect(name(s)).toBe('3/4');
    expect(s.grid!.beatsPerBar).toBe(3);
    expect(s.groove.steps).toBe(12);
    expect(s.groove.voices.find((v) => v.note === 38)!.hits.flatMap((h, i) => (h ? [i + 1] : []))).toEqual([9]);
  });

  test('7/8 and 5/8: the grouping comes from where the groups start', () => {
    const seven = final(bars(8, 3.5, (q0) => [0, 3, 5].flatMap((e) => note(q0 + e / 2, 36, 100, 10))));
    expect(name(seven)).toBe('7/8');
    expect(seven.meter!.grouping).toEqual([3, 2, 2]);
    expect(seven.groove.steps).toBe(14);
    expect(seven.groove.beats).toEqual([0, 6, 10]);
    expect(seven.position).toEqual({ bar: 8, beat: 6 });
    expect(seven.repeats.loopBars).toBe(1);
    const five = final(bars(8, 2.5, (q0) => [...note(q0, 36, 110, 10), ...note(q0 + 1, 38, 100, 10), ...[0, 1, 2, 3, 4].flatMap((e) => note(q0 + e / 2, 42, 70, 10))]));
    expect(name(five)).toBe('5/8');
    expect(five.meter!.grouping).toEqual([2, 3]);
  });

  test('2/4: a march with the accent on every downbeat', () => {
    const s = final(bars(16, 2, (q0) => [...note(q0, 36, 112, 2), ...[48, 52, 55].flatMap((p) => note(q0 + 1, p, 70))]));
    expect(name(s)).toBe('2/4');
    expect(s.grid!.beatsPerBar).toBe(2);
    expect(s.position).toEqual({ bar: 16, beat: 2 });
  });

  test('a rock beat (kick on 1 and 3, loud) stays 4/4', () => {
    const s = final(bars(8, 4, (q0) => [...note(q0, 36, 120, 10), ...note(q0 + 2, 36, 120, 10), ...note(q0 + 1, 38, 90, 10), ...note(q0 + 3, 38, 90, 10), ...[0, 1, 2, 3, 4, 5, 6, 7].flatMap((e) => note(q0 + e / 2, 42, 80, 10))]));
    expect(name(s)).toBe('4/4');
  });

  test('every 4/4 fixture case reads 4/4', () => {
    const odd = new Set(['a03-three-four', 'a04-seven-eight', 's04-melody-68']);
    const cases = readdirSync(CASES, { withFileTypes: true }).map((e) => e.name).filter((f) => f.endsWith('.mid') && !odd.has(f.replace('.mid', '')));
    expect(cases.length).toBeGreaterThan(20);
    for (const f of cases) {
      const s = streamFile(new Uint8Array(readFileSync(`${CASES}/${f}`)), f !== 's06-wrong-tempo.mid', { window: 'all' }).final;
      expect(`${f}: ${name(s)}`).toBe(`${f}: 4/4`);
    }
  });

  test('no notes, no evidence: 4/4 at no confidence; no grid, no meter', () => {
    expect(detectMeter([], 0, 64, FOUR_FOUR)).toEqual({ meter: { ...FOUR_FOUR, confidence: 0 }, anchor: 0 });
    const s = new AnalysisEngine().snapshot(0);
    expect(s.meter).toBeNull();
  });
});

describe('meter hysteresis', () => {
  /** Meter readouts over a live stream with a snapshot every 100 ms, changes only; `at` gets their quarter notes. */
  function readouts(events: EngineInput[], at: number[] = []): string[] {
    const engine = new AnalysisEngine({ window: '4' });
    const seen: string[] = [];
    let i = 0;
    const end = events[events.length - 1].t;
    for (let t = 0; t <= end + 100; t += 100) {
      const chunk: EngineInput[] = [];
      while (i < events.length && events[i].t <= t) chunk.push(events[i++]);
      engine.push(chunk);
      const m = name(engine.snapshot(t));
      if (m && m !== seen[seen.length - 1]) {
        seen.push(m);
        at.push(t / Q);
      }
    }
    return seen;
  }

  test('3/4 takes over once, after enough bars, and never flickers back', () => {
    const events = bars(16, 3, (q0) => [...note(q0, 36, 110, 10), ...note(q0 + 2, 38, 100, 10), ...[0, 1, 2, 3, 4, 5].flatMap((e) => note(q0 + e / 2, 42, e % 2 ? 60 : 100, 10))]);
    expect(readouts(events)).toEqual(['4/4', '3/4']);
  });

  test('the a03 and a04 cases change their readout once', () => {
    for (const [f, want] of [['a03-three-four', '3/4'], ['a04-seven-eight', '7/8']]) {
      const run = streamFile(new Uint8Array(readFileSync(`${CASES}/${f}.mid`)), true);
      expect(readouts(run.events)).toEqual(['4/4', want]);
    }
    // 7/8 grouped 2+2+3: beats on steps 1, 5 and 9.
    expect(streamFile(new Uint8Array(readFileSync(`${CASES}/a04-seven-eight.mid`)), true).final.groove.beats).toEqual([0, 4, 8]);
  });

  test('a steady 4/4 groove never leaves 4/4', () => {
    const events = bars(16, 4, (q0) => [...[0, 1, 2, 3].flatMap((b) => note(q0 + b, 36, 110, 10)), ...note(q0 + 1, 38, 100, 10), ...note(q0 + 3, 38, 100, 10), ...[0, 1, 2, 3, 4, 5, 6, 7].flatMap((e) => note(q0 + e / 2 + 0.25, 42, 70, 10))]);
    expect(readouts(events)).toEqual(['4/4']);
  });

  describe('a meter change mid-session: 8 bars of 4/4, then 3/4 from quarter 32', () => {
    const four = (q0: number) => [...note(q0, 36, 110, 10), ...note(q0 + 1, 38, 100, 10), ...note(q0 + 2, 36, 110, 10), ...note(q0 + 3, 38, 100, 10)];
    const three = (q0: number) => [...note(q0, 36, 110, 10), ...note(q0 + 1, 38, 100, 10), ...note(q0 + 2, 38, 100, 10)];
    const notes = [...Array.from({ length: 8 }, (_, i) => four(i * 4)).flat(), ...Array.from({ length: 24 }, (_, i) => three(32 + i * 3)).flat()];
    const events = [...clock(32 + 72), ...notes].sort((a, b) => a.t - b.t);

    test('3/4 takes over once, after winning for two of its bars, within 7 bars of 3/4', () => {
      const at: number[] = [];
      expect(readouts(events, at)).toEqual(['4/4', '3/4']);
      expect(at[1]).toBeGreaterThanOrEqual(32 + 2 * 3);
      expect(at[1]).toBeLessThanOrEqual(32 + 7 * 3);
    });

    test('the 4/4 bars keep their numbers; 3/4 bars count on from bar 9 on the first 3/4 downbeat', () => {
      // Quarter 92 is the 21st 3/4 downbeat: bar 8 + 21 = 29.
      const run = stream(events, { window: '16' }, [31.5 * Q, 92.2 * Q]);
      const [before, after] = run.marks;
      expect(name(before)).toBe('4/4');
      expect(before.position).toEqual({ bar: 8, beat: 4 });
      expect(name(after)).toBe('3/4');
      expect(after.position).toEqual({ bar: 29, beat: 1 });
      expect(after.windowBars).toEqual({ from: 14, to: 29 });
      expect(after.groove.steps).toBe(12);
      expect(after.groove.beats).toEqual([0, 4, 8]);
      const steps = (n: number) => after.groove.voices.find((v) => v.note === n)!.hits.flatMap((h, i) => (h ? [i + 1] : []));
      expect(steps(36)).toEqual([1]);
      expect(steps(38)).toEqual([5, 9]);
      expect(after.repeats.loopBars).toBe(1);
      // 104 quarters: 8 bars of 4/4 and 24 of 3/4, so the end is the downbeat of bar 33.
      expect(run.final.position).toEqual({ bar: 33, beat: 1 });
    });
  });
  describe('a meter change mid-session: 8 bars of 4/4, then 7/8 (2+2+3) from quarter 32', () => {
    const four = (q0: number) => [...note(q0, 36, 110, 10), ...note(q0 + 1, 38, 100, 10), ...note(q0 + 2, 36, 110, 10), ...note(q0 + 3, 38, 100, 10)];
    // Hits on eighths 1, 3 and 5 of 7, as a04 writes 2+2+3.
    const seven = (q0: number) => [...note(q0, 36, 110, 10), ...note(q0 + 1, 38, 100, 10), ...note(q0 + 2, 38, 100, 10)];
    const notes = [...Array.from({ length: 8 }, (_, i) => four(i * 4)).flat(), ...Array.from({ length: 24 }, (_, i) => seven(32 + i * 3.5)).flat()];
    const events = [...clock(32 + 24 * 3.5), ...notes].sort((a, b) => a.t - b.t);

    test('7/8 takes over once; bars count on in phase, with 14 steps and the 2+2+3 beats', () => {
      expect(readouts(events)).toEqual(['4/4', '7/8']);
      // Quarter 102 is the 21st 7/8 downbeat: bar 8 + 21 = 29.
      const run = stream(events, { window: '4' }, [102.1 * Q]);
      const [after] = run.marks;
      expect(name(after)).toBe('7/8');
      expect(after.meter!.grouping).toEqual([2, 2, 3]);
      expect(after.position).toEqual({ bar: 29, beat: 1 });
      expect(after.groove.steps).toBe(14);
      expect(after.groove.beats).toEqual([0, 4, 8]);
      // 116 quarters: 8 bars of 4/4 and 24 of 7/8; the clock ends exactly on the downbeat of bar 33.
      expect(run.final.position).toEqual({ bar: 33, beat: 1 });
    });
  });
});

describe('detectMeter', () => {
  const on = (pos: number, w = 1, stream = 1): MeterOnset => ({ pos, w, stream, accent: false, kick: false });

  test('a 3/4 reading needs three bars of material', () => {
    const waltz = (n: number) => Array.from({ length: n }, (_, b) => [on(b * 3, 1, 1), on(b * 3 + 1, 0.5, 2), on(b * 3 + 2, 0.5, 2)]).flat();
    expect(detectMeter(waltz(2), 0, 24, FOUR_FOUR).meter.count).toBe(4);
    expect(detectMeter(waltz(4), 0, 48, FOUR_FOUR).meter.count).toBe(3);
  });

  test('ambiguous material keeps the current reading', () => {
    // Even quarter notes repeat at every bar length.
    const even = Array.from({ length: 48 }, (_, i) => on(i));
    expect(detectMeter(even, 0, 192, FOUR_FOUR).meter.count).toBe(4);
    expect(detectMeter(even, 0, 192, { count: 3, unit: 4, grouping: null, confidence: 0.8 }).meter.count).toBe(3);
  });
});
