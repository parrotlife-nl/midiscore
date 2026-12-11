/**
 * End to end, the way Timing's output-scheduling self-test (Timing §6.5) runs against simulated ports: the
 * scheduler sends MIDI clock through a loopback, and the received pulses are analysed with core's statistics.
 */
import { describe, expect, test } from 'vitest';
import { clockJitter, createLoopback, latencySpread, Scheduler, tempoAccuracy, VirtualClock } from '../src/index';

describe('scheduled clock through a simulated loopback', () => {
  test('received clock jitter matches the loopback jitter; tempo and latency come out right', () => {
    const clock = new VirtualClock(0);
    const scheduler = new Scheduler({ clock, ticks: clock.ticks() });
    const sd = 0.4;
    const lb = createLoopback({ clock, delay: { kind: 'normal', mean: 3, sd }, seed: 21 });
    const received: number[] = [];
    lb.input.addListener((m) => m.data[0] === 0xf8 && received.push(m.timeStamp));
    const sent: number[] = [];
    scheduler.onSent((e) => e.data?.[0] === 0xf8 && sent.push(e.t));

    const clk = scheduler.midiClock(lb.output, { bpm: 120 });
    clk.start(50);
    clk.stop(50 + 500 * 1000); // 1,000 beats, 24,000 pulses
    clock.advanceTo(50 + 500 * 1000 + 100);

    expect(scheduler.stats.late).toBe(0);
    expect(sent).toHaveLength(24000);
    expect(received).toHaveLength(24000);
    const cj = clockJitter(received);
    // Phase jitter of a normal(·, sd) delay: P99 of |N(0, sd)| = 2.576 sd.
    expect(cj.p99).toBeGreaterThan(2.576 * sd * 0.9);
    expect(cj.p99).toBeLessThan(2.576 * sd * 1.1);
    expect(cj.p50).toBeCloseTo(0.674 * sd, 1);
    expect(Math.abs(tempoAccuracy(received, 120).ppm)).toBeLessThan(5);
    const latency = latencySpread(received.map((t, i) => t - sent[i]));
    expect(latency.median).toBeCloseTo(3, 1);
  });
});
