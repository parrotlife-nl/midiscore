/**
 * "Describe it" rules (proposal §8) against the MIDAS fixtures, through the live path (fileToInputs → engine →
 * snapshot), and the rule that a fragment below its threshold is held back rather than said.
 */
import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { emptySnapshot, type Snapshot } from '../src/engine';
import { describe as fragments, line, THRESHOLDS, type Fragment, type FragmentId } from '../src/ui/describe';
import { ROOT, streamFile } from './helpers';

const snap = (name: string, window: '4' | '16' | 'all' = '16'): Snapshot =>
  streamFile(new Uint8Array(readFileSync(`${ROOT}/tests/fixtures/midas/${name}.mid`)), name !== 's06-wrong-tempo', { window }).final;
const shown = (fs: Fragment[]) => Object.fromEntries(fs.filter((f) => f.shown).map((f) => [f.id, f.text])) as Partial<Record<FragmentId, string>>;
const get = (fs: Fragment[], id: FragmentId) => fs.find((f) => f.id === id)!;

describe('Describe it against the fixtures', () => {
  test('a01: straight 128, four-on-the-floor, clap on 2 and 4, 1-bar loop; the weak key is held back', () => {
    const fs = fragments(snap('a01-straight-128'));
    expect(shown(fs)).toMatchObject({ kick: 'four-on-the-floor kick', hats: '16th hats', swing: 'straight hats', backbeat: 'clap on 2 and 4', loop: '1-bar loop', tempo: '128 BPM from MIDI clock' });
    expect(line(fs)).toBe('Four-on-the-floor kick, straight 16th hats, clap on 2 and 4, bass on the grid, 1-bar loop, 128 BPM from MIDI clock.');
    const key = get(fs, 'key');
    expect(key.shown).toBe(false);
    expect(key.confidence).toBeLessThan(THRESHOLDS.key);
    expect(key.reason).toMatch(/not sure enough/);
    expect(get(fs, 'meter')).toMatchObject({ shown: false, reason: '4/4 goes without saying' });
  });

  test('a14: the hats swing 66 % in the last section', () => {
    const fs = fragments(snap('a14-swing-sections', '4'));
    const pctV = Number(shown(fs).swing!.match(/^(\d+) % 16th swing on the hats$/)![1]);
    expect(Math.abs(pctV - 66)).toBeLessThanOrEqual(2);
    expect(line(fs)).toContain(`16th hats with ${pctV} % 16th swing`);
    expect(shown(fs).backbeat).toBe('snare on 2 and 4');
  });

  test('a15: bass laid back 11 ms; the kick on the grid does not change that', () => {
    const fs = fragments(snap('a15-offsets'));
    const ms = Number(shown(fs).bass!.match(/^bass laid back (\d+) ms$/)![1]);
    expect(Math.abs(ms - 11)).toBeLessThanOrEqual(2);
  });

  test('a06: i–VI–III–VII in A minor as one phrase, 4-bar loop', () => {
    const fs = fragments(snap('a06-a-minor'));
    expect(shown(fs)).toMatchObject({ progression: 'chords i–VI–III–VII', key: 'in A minor', loop: '4-bar loop' });
    expect(line(fs)).toContain('chords i–VI–III–VII in A minor, 4-bar loop');
    expect(get(fs, 'kick')).toMatchObject({ shown: false, text: null, reason: 'no kick drum' });
  });

  test('a20: a 2-bar loop with a broken kick', () => {
    const fs = fragments(snap('a20-variation'));
    expect(shown(fs)).toMatchObject({ kick: 'broken kick', loop: '2-bar loop', backbeat: 'snare on 2 and 4' });
  });

  test('meters other than 4/4 are said: a03 in 3/4, a04 in 7/8 grouped 2+2+3', () => {
    expect(shown(fragments(snap('a03-three-four')))).toMatchObject({ meter: 'in 3/4', kick: 'kick on 1', backbeat: 'snare on 3' });
    expect(shown(fragments(snap('a04-seven-eight'))).meter).toBe('in 7/8 (2+2+3)');
  });

  test('s06: the tempo source says it was estimated', () => {
    expect(shown(fragments(snap('s06-wrong-tempo'))).tempo).toBe('about 128 BPM, estimated from the notes');
  });

  test('a13 (sparse): too few notes, so swing and bass timing are held back with their confidence', () => {
    const fs = fragments(snap('a13-sparse'));
    for (const id of ['swing', 'bass'] as const) {
      expect(get(fs, id).shown).toBe(false);
      expect(get(fs, id).confidence).toBeLessThan(THRESHOLDS[id]);
    }
  });
});

describe('Describe it rules', () => {
  test('nothing detected: every fragment is listed, none shown, and the line is empty', () => {
    const fs = fragments(emptySnapshot());
    expect(fs.map((f) => f.id)).toEqual(['kick', 'hats', 'swing', 'backbeat', 'bass', 'progression', 'key', 'loop', 'meter', 'tempo']);
    expect(fs.every((f) => !f.shown && f.reason)).toBe(true);
    expect(line(fs)).toBe('');
  });

  test('a fragment just below its threshold is held back; at the threshold it is said', () => {
    const s = emptySnapshot();
    s.repeats.loopBars = 2;
    s.repeats.identical = THRESHOLDS.loop - 0.01;
    expect(get(fragments(s), 'loop').shown).toBe(false);
    s.repeats.identical = THRESHOLDS.loop;
    expect(get(fragments(s), 'loop')).toMatchObject({ shown: true, text: '2-bar loop', reason: null });
    expect(line(fragments(s))).toBe('2-bar loop.');
  });

  test('ghost notes go with the snare', () => {
    const s = emptySnapshot();
    const hits = new Array(16).fill(0);
    hits[4] = hits[12] = 4;
    s.groove.voices = [{ voice: 'x:10', note: 38, name: 'snare', velocity: hits.map(() => 90), offsetMs: hits.map(() => 0), hits }];
    s.timing.drumNotes = [{ voice: 'x:10', name: 'snare', note: 38, notes: 11, offsetMs: 0, offsetPct16: 0, spreadMs: 0, spread: null, swingPct: 50, swingGrid: '16th', flams: 0, flamMs: null, ghosts: 3, accents: 0 }];
    expect(get(fragments(s), 'backbeat').text).toBe('snare on 2 and 4 with 3 ghost notes');
  });

  test('the progression counts one chord per bar: passing chords inside a bar are left out', () => {
    const s = emptySnapshot();
    s.key.best = { tonic: 'E', tonicPc: 4, mode: 'minor', majorMinor: 'minor', name: 'E minor', confidence: 0.9, scale: [4, 6, 7, 9, 11, 0, 2] };
    s.repeats.chordCycleBars = 2;
    const c = (bar: number, beat: number, symbol: string, numeral: string) => ({ bar, beat, t: 0, symbol, numeral, confidence: 1 });
    s.chords.recent = [c(1, 1, 'Em', 'i'), c(1, 3, 'Em7/D', 'i42'), c(2, 1, 'C', 'VI'), c(2, 3, 'Cmaj7', 'VImaj7'), c(3, 1, 'Em', 'i'), c(3, 3, 'Em7/D', 'i42'), c(4, 1, 'C', 'VI'), c(4, 3, 'Cmaj7', 'VImaj7')];
    expect(get(fragments(s), 'progression')).toMatchObject({ text: 'chords i–VI', shown: true });
  });
});
