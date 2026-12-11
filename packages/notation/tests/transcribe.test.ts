import { describe, expect, test } from 'vitest';
import * as F from '../../../tests/fixtures/build';
import { run, file } from '../../../tests/helpers';
import { summarize } from '../src/transcribe/summary';
import { chordText } from '@miditools/core';

const bars = (s: string) => s.split('\n').filter((l) => /^\s+\d+\|/.test(l)).map((l) => l.replace(/^\s+\d+\|\s*/, ''));

describe('fixture 1: drum loop', () => {
  const { score } = run(file(F.drumLoop()));
  test('percussion staff with GM positions, open hi-hat and ghost note', () => {
    expect(score.parts[0].staves[0].clefs[0].clef).toBe('perc');
    expect(bars(summarize(score))).toEqual([
      '[F4 G5x]:8 G5x:8 [C5 G5x]:8 G5x:8 [F4 G5x]:8 G5x:16 F4:16 [C5 G5x]:8 G5x:16o C5():16',
      '[F4 G5x]:8 G5x:8 [C5 G5x]:8 G5x:8 [F4 G5x]:8 G5x:16 F4:16 [C5 G5x]:8 G5x:16o C5():16',
    ]);
  });
  test('beams per beat', () => {
    const evs = score.parts[0].staves[0].measures[0].voices[0].events;
    const groups = new Set(evs.map((e) => e.beam));
    expect(groups.size).toBe(4);
    expect(evs.every((e) => e.beam)).toBe(true);
  });
});

describe('fixture 2: bassline', () => {
  const { score, info } = run(file(F.bassline()));
  test('E minor, bass clef, accents on the beat', () => {
    expect(score.measures[0].key).toEqual({ fifths: 1, mode: 'minor' });
    expect(info.keyCandidates[0].mode).toBe('minor');
    expect(score.parts[0].staves[0].clefs[0].clef).toBe('bass');
    expect(bars(summarize(score))[0]).toBe('E2:16> E2:16 E3:16 E2:16 G2:16> E2:16 B2:16 A2:16 E2:16> E2:16 E3:16 E2:16 G2:16> A2:16 B2:16 D3:16');
  });
  test('sliding (overlapping) notes get a slur', () => {
    const evs = score.parts[0].staves[0].measures[0].voices[0].events;
    expect(evs[12].slurs?.[0]).toMatch(/^s:/);
    expect(evs[15].slurs?.[0]).toMatch(/^e:/);
  });
  test('no chord symbols from a single bass line', () => expect(score.harmony).toEqual([]));
});

describe('fixture 3: chord pad', () => {
  const { score } = run(file(F.chordPad()));
  test('long notes tied across bar lines', () => {
    expect(bars(summarize(score))).toEqual([
      '[A3~ C4~ E4~ G4~]:1',
      '[A3 C4 E4 G4]:2 [F3~ A3~ C4~ E4~]:2',
      '[F3 A3 C4 E4]:1',
      '[G3~ C4~ E4~ G4~]:1',
      '[G3 C4 E4 G4]:2 [G3~ B3~ D4~ G4~]:2',
      '[G3 B3 D4 G4]:1',
    ]);
  });
  test('chord symbols', () => {
    expect(score.harmony.map((h) => `${h.measure + 1}@${h.at.n}/${h.at.d} ${chordText(h.symbol, 'standard')}`)).toEqual(['1@0/1 Am7', '2@1/2 Fmaj7', '4@0/1 C/G', '5@1/2 G']);
    expect(chordText(score.harmony[1].symbol, 'jazz')).toBe('F△7');
  });
});

describe('fixture 4: 6/8 melody', () => {
  const { score } = run(file(F.sixEight()), { meter: { count: 6, unit: 8 } });
  test('grouped by dotted quarter, D major', () => {
    expect(score.measures[0].key).toEqual({ fifths: 2, mode: 'major' });
    expect(bars(summarize(score))).toEqual(['D4:8 E4:8 F#4:8 G4:4 A4:8', 'B4:4. A4:4.', 'G4:8 F#4:8 E4:8 D4:4.', 'C#4:8. D4:16 E4:8 D4:4.']);
  });
  test('beams by dotted-quarter beat', () => {
    const evs = score.parts[0].staves[0].measures[0].voices[0].events;
    expect(evs[0].beam).toBeDefined();
    expect(evs[0].beam).toBe(evs[2].beam);
    expect(evs[4].beam).toBeUndefined(); // lone 8th
  });
  test('meter is taken from the file', () => {
    const r = run(file(F.sixEight()));
    // the file's time signature at bar 1 is the default only when the user sets it; file meter map later entries apply
    expect(r.score.measures[0].meter).toEqual({ count: 4, unit: 4 });
  });
});

describe('fixture 5: hand-played swing melody', () => {
  const { score } = run(file(F.swingMelody()));
  test('swing detected and written straight', () => {
    expect(score.meta.swing).toBeGreaterThan(0.6);
    expect(score.meta.swing).toBeLessThan(0.68);
    for (const b of bars(summarize(score))) expect(b.split(' ').every((e) => e.endsWith(':8'))).toBe(true);
  });
  test('swing off: no straight 8ths', () => {
    const r = run(file(F.swingMelody()), { swing: 'off' });
    expect(r.score.meta.swing).toBeUndefined();
  });
});

describe('fixture 6: live without clock', () => {
  const { score } = run(F.liveNoClock(), { bpm: 100 });
  test('count-in removed, quarters on the beat', () => {
    expect(score.measures[0].tempo).toBe(100);
    expect(bars(summarize(score))).toEqual(['C4:4 E4:4 G4:4 C5:4', 'G4:4 E4:4 C4:4 G3:4']);
  });
});

describe('live with MIDI clock', () => {
  const { score } = run(F.liveWithClock());
  test('positions and tempo from clock pulses', () => {
    expect(score.measures[0].tempo).toBe(90);
    expect(bars(summarize(score))).toEqual(['C3:4 E3:4 G3:4 C4:4', 'G3:4 E3:4 C3:4 G2:4']);
  });
});

describe('staccato and length rules (§6.4)', () => {
  test('short 8ths with a 50% gate in a whole part are not staccato (gate setting)', () => {
    const n: F.N[] = [];
    for (let i = 0; i < 8; i++) n.push({ ch: 0, p: 60 + (i % 3), on: i * 240, len: 120 });
    const { score } = run(file(F.smf(n)));
    expect(bars(summarize(score))[0]).not.toContain('.');
  });
  test('a few detached quarters among legato notes get staccato', () => {
    const n: F.N[] = [];
    for (let i = 0; i < 8; i++) n.push({ ch: 0, p: 60 + i, on: i * 480, len: i % 4 === 3 ? 240 : 470 });
    const { score } = run(file(F.smf(n)));
    expect(bars(summarize(score))).toEqual(['C4:4 C#4:4 D4:4 D#4:4.', 'E4:4 F4:4 F#4:4 G4:4.']);
  });
  test('a short note in a long gap becomes note + rests', () => {
    const { score } = run(file(F.smf([{ ch: 0, p: 64, on: 0, len: 200 }, { ch: 0, p: 67, on: 1920, len: 1900 }])));
    expect(bars(summarize(score))).toEqual(['E4:8 r8 r4 r2', 'G4:1']);
  });
  test('drum hit followed by a long gap: quarter plus rests', () => {
    const { score } = run(file(F.smf([{ ch: 9, p: 36, on: 0, len: 10 }, { ch: 9, p: 36, on: 1920, len: 10 }])));
    expect(bars(summarize(score))[0]).toBe('F4:4 r4 r2');
  });
});

describe('clef (§6.9)', () => {
  test('octave clefs for very low and very high parts', () => {
    const low = [28, 31, 33, 35].map((p, i) => ({ ch: 2, p, on: i * 480, len: 400 }));
    const hi = [86, 88, 90, 91].map((p, i) => ({ ch: 3, p, on: i * 480, len: 400 }));
    const { score } = run(file(F.smf([...low, ...hi])));
    expect(score.parts.map((p) => p.staves[0].clefs[0].clef)).toEqual(['bass8vb', 'treble8va']);
  });
});

describe('triplets', () => {
  test('8th-note triplets are found by the grid choice', () => {
    const n: F.N[] = [];
    for (let i = 0; i < 12; i++) n.push({ ch: 0, p: 60 + (i % 5), on: i * 160 + (i % 2 ? 6 : -4) + 20, len: 140 });
    const { score } = run(file(F.smf(n)));
    expect(bars(summarize(score))[0].split(' ').slice(0, 6).every((e) => e.endsWith('8t'))).toBe(true);
    expect(score.measures[0].grid).toBe('8t');
  });
  test('a slightly late 16th stays a 16th', () => {
    const n: F.N[] = [0, 120, 240, 395].map((on, i) => ({ ch: 0, p: 60 + i, on, len: 100 }));
    const { score } = run(file(F.smf(n)));
    expect(bars(summarize(score))[0].split(' ').slice(0, 4).every((e) => e.endsWith(':16'))).toBe(true);
  });
});

describe('dynamics and hairpins (§6.10)', () => {
  test('a level change that lasts writes markings; a crescendo writes a hairpin', () => {
    const n: F.N[] = [];
    for (let b = 0; b < 4; b++) for (let i = 0; i < 4; i++) n.push({ ch: 0, p: 60 + i, on: b * 1920 + i * 480, len: 470, v: b < 2 ? 40 : 100 });
    for (let i = 0; i < 6; i++) n.push({ ch: 0, p: 70, on: 4 * 1920 + i * 240, len: 230, v: 50 + i * 10 });
    const { score } = run(file(F.smf(n)));
    const sm = score.parts[0].staves[0].measures;
    expect(sm[0].dynamics?.[0].mark).toBe('p');
    expect(sm[2].dynamics?.[0].mark).toBe('f');
    expect(sm.some((m) => m.hairpins?.some((h) => h.form === 'cres'))).toBe(true);
  });
  test('flat sequencer velocities write no dynamics', () => {
    const { score } = run(file(F.bassline()));
    expect(score.parts[0].staves[0].measures.every((m) => !m.dynamics)).toBe(true);
  });
});
