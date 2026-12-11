import { describe, expect, test } from 'vitest';
import capture from './fixtures/raw/minilogue-xd-running.json';
import { run } from './helpers';
import { summarize } from '../src/transcribe/summary';
import { beatPhase } from '../src/transcribe/timing';
import type { RawRecording } from '../src/model/raw';

// Real capture (Korg minilogue xd, USB port 2): a one-bar 16-step bass loop at 120 BPM with MIDI clock, already
// running when capture started, so there is no Start or Song Position Pointer. [ms, ...bytes] per event.
const cap = capture as number[][];
const pulseT = cap.filter((e) => e[1] === 0xf8).map((e) => e[0]);
const LOOP = 'Ab2:16> Ab1:8. Ab3:16 Ab2:16> r16 G1:8. G1:8. G1:16 G2:16 G1:16 r16 G1:8.';

/** What the app records when Record is pressed shortly before clock pulse p, with the song position unknown. */
function joinAt(p: number): RawRecording {
  const t0 = pulseT[p] - 5;
  const events = cap.filter((e) => e[0] >= t0).map(([t, ...bytes]) => ({ t, bytes }));
  return { source: 'live', events, timing: { clock: true, bpm: 120, phaseUnknown: true, startPulse: 777 + p, stop: cap[cap.length - 1][0] } };
}

describe('live: joining a running sequencer without Start (real device capture)', () => {
  test.each([96, 97, 98, 99, 100, 101])('press before pulse %i: rhythm on the 16th grid, bar 2 is the loop', (p) => {
    const lines = summarize(run(joinAt(p)).score).split('\n');
    expect(lines[0]).toMatch(/^meter 4\/4 key -2m tempo 1(19|20)/);
    expect(lines[3]).toBe(`  2| ${LOOP}`);
    expect(lines.join('\n')).not.toMatch(/:32|swing/);
  });

  test('press on the loop downbeat: bar 1 is the full loop', () => {
    expect(summarize(run(joinAt(96)).score).split('\n')[2]).toBe(`  1| ${LOOP}`);
  });

  test('beatPhase finds the beat from onsets that sit one pulse late', () => {
    const on = [0, 6, 18, 24, 36, 48, 60, 66, 72, 84].map((x) => ({ p: x + 13 + 0.9, vel: 100 }));
    expect(beatPhase(on)).toBeCloseTo(13 + 1, 0);
    expect(beatPhase(on.slice(0, 3))).toBeNull();
  });
});
