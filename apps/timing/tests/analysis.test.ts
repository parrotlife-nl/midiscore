import { FOLLOW_OFFSET_FLAG_MS } from '@miditools/core';
import { describe, expect, test } from 'vitest';
import {
  analyzeClock,
  analyzeDrift,
  analyzeFollow,
  analyzePings,
  classifyPulses,
  expectedPositions,
  matchPings,
  musicianLine,
  pairBeats,
} from '../src/analysis';
import { inputGridMs, inputPrecision } from '../src/analysis/selftest';
import type { ClockRaw, FollowRaw, PingRaw } from '../src/types';

const PULSE = 60000 / (120 * 24);
const pulses = (n: number, f: (k: number) => number = () => 0) => Array.from({ length: n }, (_, k) => 1000 + k * PULSE + f(k));

describe('pulse classification', () => {
  test('a steady clock: all normal', () => {
    const c = classifyPulses(pulses(100));
    expect(c).toMatchObject({ dropped: 0, extra: 0 });
    expect(c.times).toHaveLength(100);
    expect(c.pulseNumbers[99]).toBe(99);
  });

  test('dropped pulses keep the true pulse numbers', () => {
    const p = pulses(100).filter((_, k) => k !== 10 && k !== 50 && k !== 51);
    const c = classifyPulses(p);
    expect(c.dropped).toBe(3);
    expect(c.extra).toBe(0);
    expect(c.pulseNumbers[c.pulseNumbers.length - 1]).toBe(99);
    // Intervals across a dropped pulse are not normal intervals.
    expect(c.normalIntervals.every((d) => Math.abs(d - PULSE) < 1e-9)).toBe(true);
  });

  test('an extra pulse halfway: the two halves merge', () => {
    const p = pulses(100);
    p.splice(21, 0, p[20]! + PULSE / 2);
    p.splice(71, 0, p[70]! + PULSE * 0.45);
    const c = classifyPulses(p);
    expect(c).toMatchObject({ dropped: 0, extra: 2 });
    expect(c.times).toHaveLength(100);
  });

  test('a heavily jittered but complete clock is not misread', () => {
    // ±4.5 ms alternating: intervals swing between 11.8 and 29.8 ms.
    const c = classifyPulses(pulses(200, (k) => (k % 2 ? 4.5 : -4.5)));
    expect(c).toMatchObject({ dropped: 0, extra: 0 });
  });

  test('clock analysis: dropped pulses force loose and give advice', () => {
    const raw: ClockRaw = { kind: 'clock', pulses: pulses(1500).filter((_, k) => k !== 700), transport: [] };
    const a = analyzeClock(raw, { test: 'clock-stability', bpm: 120, floorMs: 0.01, stoppedEarly: false });
    expect(a.result.dropped).toBe(1);
    expect(a.judgement.verdict).toBe('loose');
    expect(a.judgement.reason).toBe('Loose: 1 dropped pulse.');
    expect(a.judgement.advice).toMatch(/check the cable/);
    expect(a.result.tempoAccuracy?.ppm).toBeCloseTo(0, 3);
  });

  test('clock analysis: nothing in is short with advice', () => {
    const a = analyzeClock({ kind: 'clock', pulses: [], transport: [] }, { test: 'clock-stability', floorMs: 0.01, stoppedEarly: false });
    expect(a.judgement.verdict).toBe('short');
    expect(a.judgement.advice).toMatch(/send MIDI clock/);
  });
});

describe('ping matching', () => {
  const pings = [
    { sent: 0, note: 36, velocity: 1 },
    { sent: 50, note: 37, velocity: 1 },
    { sent: 100, note: 38, velocity: 1 },
    { sent: 150, note: 36, velocity: 2 },
  ];

  test('matches by note and velocity, counts lost and unmatched', () => {
    const m = matchPings(pings, [
      { t: 152, note: 36, velocity: 2 },
      { t: 2, note: 36, velocity: 1 },
      { t: 53, note: 37, velocity: 1 },
      { t: 60, note: 99, velocity: 9 },
    ]);
    expect(m.returned).toEqual([2, 53, null, 152]);
    expect(m.unmatched).toBe(1);
  });

  test('a return before its ping, or after the window, does not match', () => {
    const m = matchPings([{ sent: 100, note: 40, velocity: 3 }], [
      { t: 90, note: 40, velocity: 3 },
      { t: 1200, note: 40, velocity: 3 },
    ]);
    expect(m.returned).toEqual([null]);
    expect(m.unmatched).toBe(2);
  });

  test('a ping returned twice: the second is unmatched', () => {
    const m = matchPings([{ sent: 0, note: 40, velocity: 3 }], [
      { t: 2, note: 40, velocity: 3 },
      { t: 3, note: 40, velocity: 3 },
    ]);
    expect(m.returned).toEqual([2]);
    expect(m.unmatched).toBe(1);
  });

  test('lost pings stay out of the latency figures and give advice', () => {
    const raw: PingRaw = {
      kind: 'pings',
      loadPerSecond: 0,
      unmatched: 0,
      pings: Array.from({ length: 300 }, (_, i) => ({ sent: i * 60, note: 36, velocity: 1, returned: i % 100 === 0 ? null : i * 60 + 2 })),
    };
    const a = analyzePings(raw, { floorMs: 0.01, stoppedEarly: false });
    expect(a.result).toMatchObject({ sent: 300, lost: 3, median: 2, spread: 0 });
    // A lost ping is a counted fault: the run is loose, as a dropped pulse makes a clock loose.
    expect(a.judgement.verdict).toBe('loose');
    expect(a.judgement.reason).toBe('Loose: 3 of 300 pings were lost.');
    expect(a.judgement.advice).toMatch(/3 of 300 pings were lost: check the cable/);
  });

  test('a growing delay is a queue: loose, named, even when most pings come back too late to match', () => {
    // As on the real 18i8 at 1000 CC/s: the delay grows ~95 ms per second, and after ~10 s nothing matches any more.
    const pings = Array.from({ length: 500 }, (_, i) => {
      const sent = i * 60;
      const delay = 2 + sent * 0.095;
      return { sent, note: 36 + (i % 50), velocity: 1, returned: delay <= 1000 ? sent + delay : null };
    });
    const lost = pings.filter((p) => p.returned === null).length;
    const a = analyzePings({ kind: 'pings', loadPerSecond: 1000, unmatched: lost - 20, pings }, { floorMs: 0.1, stoppedEarly: false });
    expect(a.judgement.verdict).toBe('loose');
    expect(a.judgement.advice).toMatch(/^Messages queue up: the delay grows by 95 ms per second and \d+ of 500 pings came back too late or not at all\. At 1000 CC messages per second DIN is congested/);
  });

  test('losses that are all unmatched returns on a quiet, steady line point at the browser, not the cable', () => {
    // As in Firefox: scattered pings whose returns came back at times that cannot be theirs.
    const pings = Array.from({ length: 500 }, (_, i) => ({ sent: i * 60, note: 36 + (i % 50), velocity: 1, returned: i % 17 === 4 ? null : i * 60 + 0.9 + (i % 7) * 0.1 }));
    const lost = pings.filter((p) => p.returned === null).length;
    const a = analyzePings({ kind: 'pings', loadPerSecond: 0, unmatched: lost, pings }, { floorMs: 0.02, stoppedEarly: false });
    expect(a.judgement.verdict).not.toBe('loose');
    expect(a.judgement.advice).toBe(`${lost} of 500 pings came back with times that cannot be theirs: this browser's MIDI timestamps are unreliable, so those are left out. The cable is fine; measure in Chrome or Edge for exact figures.`);
  });

  test('under load, congestion advice', () => {
    const raw: PingRaw = {
      kind: 'pings',
      loadPerSecond: 800,
      unmatched: 0,
      pings: Array.from({ length: 300 }, (_, i) => ({ sent: i * 60, note: 36, velocity: 1, returned: i * 60 + 2 + (i % 10) })),
    };
    const a = analyzePings(raw, { floorMs: 0.01, stoppedEarly: false });
    expect(a.judgement.verdict).toBe('loose');
    expect(a.judgement.advice).toMatch(/800 CC messages per second.*DIN is congested/);
  });
});

describe('follow offsets', () => {
  /** Clock sent from Start at 1000: `beats` beats at 120 BPM, then `beats2` at 125. */
  function clockSent(beats: number, beats2 = 0) {
    const out: number[] = [];
    let t = 1000;
    for (let i = 0; i < beats * 24; i++, t += PULSE) out.push(t);
    const p2 = 60000 / (125 * 24);
    for (let i = 0; i < beats2 * 24; i++, t += p2) out.push(t);
    return out;
  }

  test('swing is found, reported and taken out of offset and spread (as the TR-8S played it)', () => {
    const sent = clockSent(60);
    const expected = expectedPositions({ clockSent: sent, startSent: 1000, noteEvery: '16th' });
    // Straight 16ths 3 ms late with ±1 ms wobble; every odd 16th another 36 ms later.
    const notes = expected.map((t, i) => t + 3 + ((i * 7) % 5) * 0.5 - 1 + (i % 2 === 1 ? 36 : 0));
    const a = analyzeFollow({ kind: 'follow', clockSent: sent, startSent: 1000, notes, noteEvery: '16th' }, { floorMs: 0.1, stoppedEarly: false });
    expect(a.result.swingMs).toBeCloseTo(36, 0);
    expect(a.result.offset).toBeCloseTo(3, 0);
    expect(a.result.spread).toBeLessThan(3);
    expect(a.judgement.verdict).not.toBe('loose');
    expect(a.judgement.advice).toMatch(/^Every second 16th comes 36 ms after the straight grid: swing \(shuffle\) is on/);
    // The per-note offsets stay as measured, for the chart and the CSV.
    expect(Math.max(...a.result.offsets.map(([, o]) => o))).toBeGreaterThan(38);
  });

  test('a straight pattern, and notes on every beat, have no swing', () => {
    const sent = clockSent(60);
    const expected = expectedPositions({ clockSent: sent, startSent: 1000, noteEvery: '16th' });
    const straight = expected.map((t, i) => t + 3 + ((i * 7) % 5) * 0.5);
    expect(analyzeFollow({ kind: 'follow', clockSent: sent, startSent: 1000, notes: straight, noteEvery: '16th' }, { floorMs: 0.1, stoppedEarly: false }).result.swingMs).toBeUndefined();
    const beats = expectedPositions({ clockSent: sent, startSent: 1000, noteEvery: 'beat' });
    const onBeats = beats.map((t, i) => t + 3 + (i % 2) * 36);
    expect(analyzeFollow({ kind: 'follow', clockSent: sent, startSent: 1000, notes: onBeats, noteEvery: 'beat' }, { floorMs: 0.1, stoppedEarly: false }).result.swingMs).toBeUndefined();
  });

  test('expected positions are every 6th pulse from Start (or every 24th)', () => {
    const sent = clockSent(4);
    expect(expectedPositions({ clockSent: sent, startSent: 1000, noteEvery: '16th' })).toHaveLength(16);
    expect(expectedPositions({ clockSent: sent, startSent: 1000, noteEvery: 'beat' })).toEqual([1000, 1500, 2000, 2500].map((x) => expect.closeTo(x, 6)));
  });

  test('offsets follow the actual pulses across a tempo step', () => {
    const sent = clockSent(40, 40);
    const expected = expectedPositions({ clockSent: sent, startSent: 1000, noteEvery: '16th' });
    const raw: FollowRaw = {
      kind: 'follow',
      clockSent: sent,
      startSent: 1000,
      tempoStepAt: sent[40 * 24]!,
      notes: expected.map((t) => t + 3),
      noteEvery: '16th',
    };
    const a = analyzeFollow(raw, { floorMs: 0.01, stoppedEarly: false });
    expect(a.result.notes).toBe(320);
    expect(a.result.offset).toBeCloseTo(3, 6);
    expect(a.result.spread).toBeCloseTo(0, 6);
    expect(a.result.startResponse).toBeCloseTo(3, 6);
    expect(a.result.tempoChangeBeats).toBe(0);
    expect(a.judgement.verdict).toBe('tight');
    expect(a.judgement.advice).toBe('The device plays 3 ms late when slaved: delay its track by −3 ms.');
  });

  test('a follower that lags the tempo step settles after a few beats', () => {
    const sent = clockSent(40, 40);
    const expected = expectedPositions({ clockSent: sent, startSent: 1000, noteEvery: '16th' });
    const step = sent[40 * 24]!;
    // For two beats after the step, notes inside the beat drift by 5 ms per 16th (the old tempo), then they are on time.
    const notes = expected.map((t, i) => (t >= step && t < step + 2 * 480 ? t + (i % 4) * 5 : t));
    const a = analyzeFollow({ kind: 'follow', clockSent: sent, startSent: 1000, tempoStepAt: step, notes, noteEvery: '16th' }, { floorMs: 0.01, stoppedEarly: false });
    expect(a.result.tempoChangeBeats).toBeGreaterThanOrEqual(1.5);
    expect(a.result.tempoChangeBeats).toBeLessThanOrEqual(2.5);
  });

  test('an offset above the flag threshold is flagged', () => {
    const sent = clockSent(60);
    const expected = expectedPositions({ clockSent: sent, startSent: 1000, noteEvery: '16th' });
    const a = analyzeFollow({ kind: 'follow', clockSent: sent, startSent: 1000, notes: expected.map((t) => t + 12), noteEvery: '16th' }, { floorMs: 0.01, stoppedEarly: false });
    expect(a.result.offset).toBeGreaterThan(FOLLOW_OFFSET_FLAG_MS);
    expect(a.result.offsetFlagged).toBe(true);
    expect(a.judgement.advice).toMatch(/plays 12 ms late when slaved: delay its track by −12 ms/);
  });
});

describe('input grid', () => {
  const PULSE_120 = 60000 / (120 * 24);
  test('pulses timestamped in whole ms with a drifting fraction (Windows) show a 1 ms grid', () => {
    // True times with ±0.4 ms wobble, handed over as whole ms plus a fraction drifting from 0.0 to 0.3 (as in Chrome).
    const pulses = Array.from({ length: 1440 }, (_, i) => {
      const t = 1000 + i * PULSE_120 + Math.sin(i * 1.7) * 0.4;
      return Math.floor(t) + Math.round((i / 1440) * 3) / 10;
    });
    expect(inputGridMs(pulses)).toBe(1);
    const r = inputPrecision([1.03, 2.51, 3.77], pulses);
    expect(r.floorMs).toBe(1);
    expect(r.inputQuantumMs).toBe(1);
  });

  test('free timestamps, too few pulses, and a tempo whose pulse gap is whole ms: no grid', () => {
    const free = Array.from({ length: 1440 }, (_, i) => 1000 + i * PULSE_120 + Math.sin(i * 1.7) * 0.4);
    expect(inputGridMs(free)).toBeUndefined();
    expect(inputGridMs(free.slice(0, 40).map(Math.floor))).toBeUndefined();
    const at125 = Array.from({ length: 1440 }, (_, i) => Math.floor(1000 + i * 20 + Math.sin(i * 1.7) * 0.4));
    expect(inputGridMs(at125)).toBeUndefined();
    expect(inputPrecision([1.03, 2.51, 3.77], free).floorMs).toBeLessThan(1);
  });
});

describe('drift pairing', () => {
  test('pairs each A beat with the nearest B within half a beat', () => {
    const a = [0, 500, 1000, 1500];
    const b = [3, 498, 1260, 1504];
    const p = pairBeats(a, b, 500, false);
    expect(p.times).toEqual([0, 500, 1500]);
    expect(p.offsets).toEqual([3, -2, 4]);
  });

  test('free-run offsets are unwrapped past half a beat', () => {
    const a = Array.from({ length: 20 }, (_, i) => i * 500);
    const b = a.map((t, i) => t + 200 + i * 10);
    // From beat 6 on, B is nearer the next A beat; tracked, it keeps counting.
    const p = pairBeats(a, b, 500, true);
    expect(p.offsets).toEqual(b.map((x, i) => x - a[i]!));
  });

  test('drift in clock mode judges mean offset and trend; free-run only the trend', () => {
    const a = Array.from({ length: 400 }, (_, i) => i * 500);
    const b = a.map((t) => t + 1.5 + t * (2 / 60000));
    const synced = analyzeDrift({ kind: 'drift', a, b, mode: 'timing' }, { bpm: 120, floorMs: 0.01, stoppedEarly: false });
    expect(synced.result.trendMsPerMinute).toBeCloseTo(2, 6);
    expect(synced.judgement.parts.map((p) => p.measurement)).toEqual(['drift-offset', 'drift-trend']);
    expect(synced.result.musicianLine).toBeUndefined();
    const free = analyzeDrift({ kind: 'drift', a, b: a.map((t) => t + 100 + t * (2.5 / 60000)), mode: 'free-run' }, { bpm: 120, floorMs: 0.01, stoppedEarly: false });
    expect(free.judgement.parts.map((p) => p.measurement)).toEqual(['drift-trend']);
    expect(free.judgement.verdict).toBe('acceptable');
    expect(free.result.musicianLine).toBe('a 16th apart after 50 minutes');
  });

  test('musician line', () => {
    expect(musicianLine(0.05, 120)).toBeUndefined();
    expect(musicianLine(-3, 120)).toBe('a 16th apart after 42 minutes');
    expect(musicianLine(300, 120)).toBe('a 16th apart after 25 seconds');
    expect(musicianLine(0.5, 120)).toBe('a 16th apart after 4.2 hours');
  });
});

describe('short', () => {
  test('stopped early reads short with the provisional word', () => {
    const raw: ClockRaw = { kind: 'clock', pulses: pulses(3000), transport: [] };
    const a = analyzeClock(raw, { test: 'clock-stability', bpm: 120, floorMs: 0.01, stoppedEarly: true });
    expect(a.judgement.verdict).toBe('short');
    expect(a.judgement.stoppedEarly).toBe(true);
    expect(a.judgement.parts[0]!.result.provisional).toBe('tight');
    expect(a.judgement.reason).toMatch(/stopped early; it would read tight/);
  });

  test('too few samples read short (core rule)', () => {
    const a = analyzeClock({ kind: 'clock', pulses: pulses(500), transport: [] }, { test: 'clock-stability', floorMs: 0.01, stoppedEarly: false });
    expect(a.judgement.verdict).toBe('short');
    expect(a.judgement.parts[0]!.result.provisional).toBe('tight');
  });

  test('stopped early with a dropped pulse stays loose', () => {
    const raw: ClockRaw = { kind: 'clock', pulses: pulses(3000).filter((_, k) => k !== 9), transport: [] };
    const a = analyzeClock(raw, { test: 'clock-stability', floorMs: 0.01, stoppedEarly: true });
    expect(a.judgement.verdict).toBe('loose');
  });
});
