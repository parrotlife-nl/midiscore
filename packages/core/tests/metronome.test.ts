import { describe, expect, test } from 'vitest';
import { beatMs, Metronome, Scheduler, VirtualClock } from '../src/index';

function setup() {
  const clock = new VirtualClock(0);
  const scheduler = new Scheduler({ clock, ticks: clock.ticks() });
  const clicks: { t: number; accent: boolean; at: number }[] = [];
  const metro = new Metronome(scheduler, (t, accent) => clicks.push({ t, accent, at: clock.now() }));
  return { clock, metro, clicks };
}

describe('Metronome', () => {
  test('a one-bar count-in clicks even when the metronome is off; accent on beat 1', () => {
    const { clock, metro, clicks } = setup();
    metro.start({ origin: 2050, bpm: 120, meter: { count: 4, unit: 4 }, countInBars: 1 });
    clock.advanceTo(6000);
    expect(clicks.map((c) => c.t)).toEqual([50, 550, 1050, 1550]);
    expect(clicks.map((c) => c.accent)).toEqual([true, false, false, false]);
    for (const c of clicks) expect(c.at).toBeLessThanOrEqual(c.t);
  });

  test('two bars of count-in, then every beat while enabled, in compound meter', () => {
    const { clock, metro, clicks } = setup();
    metro.enabled = true;
    const len = beatMs(90, { count: 6, unit: 8 }); // dotted quarter
    expect(len).toBeCloseTo(1000, 9);
    metro.start({ origin: 4100, bpm: 90, meter: { count: 6, unit: 8 }, countInBars: 2 });
    clock.advanceTo(7800);
    expect(clicks.map((c) => c.t)).toEqual([100, 1100, 2100, 3100, 4100, 5100, 6100, 7100]);
    expect(clicks.filter((c) => c.accent).map((c) => c.t)).toEqual([100, 2100, 4100, 6100]);
    metro.enabled = false; // switched off while running
    clock.advanceTo(10000);
    expect(clicks).toHaveLength(8);
    metro.enabled = true;
    metro.stop();
    clock.advanceTo(12000);
    expect(clicks).toHaveLength(8);
  });

  test('clicks that would come too late are skipped', () => {
    const { clock, metro, clicks } = setup();
    metro.enabled = true;
    metro.start({ origin: -1000, bpm: 60, meter: { count: 4, unit: 4 } });
    clock.advanceTo(2500);
    expect(clicks.map((c) => c.t)).toEqual([0, 1000, 2000]);
  });
});
