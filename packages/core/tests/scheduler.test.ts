import { describe, expect, test, vi } from 'vitest';
import { clockTicks, sampler, Scheduler, seededRandom, SimulatedOutput, VirtualClock, workerTicks, type MidiOutputPort, type TimerClock } from '../src/index';

/** An output that records what it is handed: the clock time it was handed over, the bytes and the timestamp. */
function recorder(clock: VirtualClock) {
  const sent: { at: number; data: number[]; ts: number | undefined }[] = [];
  let clears = 0;
  const port: MidiOutputPort = {
    id: 'rec',
    name: 'Recorder',
    manufacturer: '',
    kind: 'simulated',
    direction: 'output',
    state: 'connected',
    send: (data, ts) => sent.push({ at: clock.now(), data: Array.from(data), ts }),
    clear: () => (clears++, true),
  };
  return { port, sent, clears: () => clears };
}

function setup(lookAheadMs = 200, intervalMs = 25) {
  const clock = new VirtualClock(1000);
  const scheduler = new Scheduler({ clock, ticks: clock.ticks(), lookAheadMs, intervalMs });
  const out = recorder(clock);
  return { clock, scheduler, out };
}

describe('Scheduler', () => {
  test('stop() from a callback stops the rest of the same batch', () => {
    const { clock, scheduler, out } = setup();
    scheduler.at(1300, () => scheduler.stop());
    scheduler.send(out.port, [0x90, 60, 100], 1310);
    scheduler.send(out.port, [0x90, 62, 100], 1320);
    clock.advanceTo(2000);
    expect(out.sent).toHaveLength(0);
    expect(scheduler.stats.sent).toBe(1);
  });

  test('stop() from an early callback keeps what comes before its time', () => {
    const { clock, scheduler } = setup();
    // A port like Web MIDI's: clear() drops what has not left yet.
    let queued: { ts: number; data: number[] }[] = [];
    const port: MidiOutputPort = {
      id: 'wire',
      name: 'Wire',
      manufacturer: '',
      kind: 'simulated',
      direction: 'output',
      state: 'connected',
      send: (data, ts) => queued.push({ ts: ts ?? clock.now(), data: Array.from(data) }),
      clear: () => ((queued = queued.filter((m) => m.ts <= clock.now())), true),
    };
    for (const t of [1300, 1350, 1390, 1450]) scheduler.send(port, [0x90, 60, 100], t);
    scheduler.pattern({ start: 1380, intervalMs: 40, events: (_i, t) => [{ t, output: port, data: [0xf8] }] });
    scheduler.at(1400, () => scheduler.stop()); // runs up to 200 ms early
    clock.advanceTo(3000);
    expect(queued.map((m) => m.ts).sort((x, y) => x - y)).toEqual([1300, 1350, 1380, 1390]);
  });

  test('stop() does not re-send to a port that cannot clear its queue', () => {
    const { clock, scheduler } = setup();
    const queued: number[] = [];
    const port: MidiOutputPort = {
      id: 'noclear',
      name: 'No clear',
      manufacturer: '',
      kind: 'simulated',
      direction: 'output',
      state: 'connected',
      send: (_data, ts) => queued.push(ts ?? clock.now()),
      clear: () => false,
    };
    for (const t of [1300, 1350, 1390, 1450]) scheduler.send(port, [0x90, 60, 100], t);
    scheduler.at(1400, () => scheduler.stop());
    clock.advanceTo(3000);
    // Each note before the stop exactly once (1450 was not handed over yet when the callback ran at 1225).
    expect(queued).toEqual([1300, 1350, 1390]);
  });

  test('stop(t) keeps source events before t, including ones queued past the look-ahead', () => {
    const { clock, scheduler, out } = setup();
    // Each note's off comes 300 ms later, beyond the look-ahead, so it waits in the queue.
    scheduler.pattern({
      start: 1300,
      intervalMs: 500,
      events: (_i, t) => [
        { t, output: out.port, data: [0x90, 60, 100] },
        { t: t + 300, output: out.port, data: [0x80, 60, 0] },
      ],
    });
    scheduler.stop(2000);
    clock.advanceTo(4000);
    expect(out.sent.map((s) => [s.ts, s.data[0]])).toEqual([
      [1300, 0x90],
      [1600, 0x80],
      [1800, 0x90],
    ]);
  });

  test('stop(t) ends at t: earlier events still go out, later ones never', () => {
    const { clock, scheduler, out } = setup();
    for (const t of [1500, 1900, 2100, 2500]) scheduler.send(out.port, [0x90, 60, 100], t);
    scheduler.stop(2000);
    clock.advanceTo(4000);
    expect(out.sent.map((s) => s.ts)).toEqual([1500, 1900]);
  });

  test('a source added from a callback is handed over in the same refill, on time', () => {
    const { clock, scheduler, out } = setup();
    scheduler.at(1010, () => {
      scheduler.pattern({ start: 1020, intervalMs: 500, count: 1, events: (_i, t) => [{ t, output: out.port, data: [0xfa] }] });
    });
    clock.advanceTo(1100);
    expect(out.sent).toEqual([{ at: 1000, data: [0xfa], ts: 1020 }]);
    expect(scheduler.stats.late).toBe(0);
  });

  test('hands events over within the look-ahead, with their timestamps', () => {
    const { clock, scheduler, out } = setup();
    scheduler.send(out.port, [0x90, 60, 100], 1100); // within reach: at once
    scheduler.send(out.port, [0x80, 60, 0], 2000); // later: on a refill
    expect(out.sent).toEqual([{ at: 1000, data: [0x90, 60, 100], ts: 1100 }]);
    clock.advanceTo(1700);
    expect(out.sent).toHaveLength(1);
    clock.advanceTo(1825);
    expect(out.sent[1]).toEqual({ at: 1825, data: [0x80, 60, 0], ts: 2000 });
    expect(scheduler.stats).toMatchObject({ sent: 2, late: 0 });
  });

  test('every event goes out between look-ahead − interval and look-ahead before its time', () => {
    const { clock, scheduler, out } = setup(200, 25);
    for (let i = 0; i < 500; i++) scheduler.send(out.port, [0xf8], 1300 + i * 7.3);
    clock.advanceTo(6000);
    expect(out.sent).toHaveLength(500);
    for (const s of out.sent) {
      const lead = s.ts! - s.at;
      expect(lead).toBeGreaterThanOrEqual(175 - 1e-9);
      expect(lead).toBeLessThanOrEqual(200);
    }
  });

  test('stops ticking when idle and starts again on new work', () => {
    const { clock, scheduler, out } = setup();
    scheduler.send(out.port, [0xf8], 1500);
    clock.advanceTo(2000);
    const refills = scheduler.stats.refills;
    clock.advanceTo(5000);
    expect(scheduler.stats.refills).toBe(refills);
    scheduler.send(out.port, [0xf8], 6000);
    clock.advanceTo(6000);
    expect(out.sent).toHaveLength(2);
  });

  test('late refills send overdue events at once with their own timestamp, and count them', () => {
    const { clock, scheduler, out } = setup();
    let fired = false;
    // A tick source that never ticks: the page was frozen.
    const frozen = new Scheduler({ clock, ticks: { start() {}, pause() {}, stop() {} } });
    frozen.send(out.port, [0x90, 60, 1], 1500);
    frozen.at(1510, (_t, late) => (fired = late));
    clock.advanceTo(1600);
    frozen.refill();
    expect(out.sent).toEqual([{ at: 1600, data: [0x90, 60, 1], ts: 1500 }]);
    expect(fired).toBe(true);
    expect(frozen.stats).toMatchObject({ sent: 2, late: 2, maxLateMs: 100 });
    // Scheduling in the past is late too.
    scheduler.send(out.port, [0xf8], 1590);
    expect(scheduler.stats.late).toBe(1);
  });

  test('cancel and stop: nothing further is sent, outputs are cleared', () => {
    const { clock, scheduler, out } = setup();
    const h = scheduler.send(out.port, [1], 1500);
    scheduler.send(out.port, [2], 1100);
    h.cancel();
    const clk = scheduler.midiClock(out.port, { bpm: 120 });
    clk.start(1000);
    clock.advanceTo(1300);
    const before = out.sent.length;
    scheduler.stop();
    expect(out.clears()).toBe(1);
    clock.advanceTo(3000);
    expect(out.sent.length).toBe(before);
    expect(out.sent.some((s) => s.data[0] === 1)).toBe(false);
  });

  test('callbacks run ahead of their time and may schedule more', () => {
    const { clock, scheduler, out } = setup();
    const calls: number[] = [];
    scheduler.at(1500, (t) => {
      calls.push(clock.now());
      scheduler.send(out.port, [0x99], t + 10);
    });
    clock.advanceTo(1400);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toBeGreaterThanOrEqual(1300);
    expect(out.sent.map((s) => s.ts)).toEqual([1510]);
  });

  test('patterns repeat at their interval and end after count', () => {
    const { clock, scheduler, out } = setup();
    scheduler.pattern({ start: 1100, intervalMs: 100, count: 5, events: (i, t) => [{ t, output: out.port, data: [0x90, 60 + i, 1] }, { t: t + 450, output: out.port, data: [0x80, 60 + i, 0] }] });
    clock.advanceTo(3000);
    const ons = out.sent.filter((s) => s.data[0] === 0x90).map((s) => s.ts);
    const offs = out.sent.filter((s) => s.data[0] === 0x80).map((s) => s.ts);
    expect(ons).toEqual([1100, 1200, 1300, 1400, 1500]);
    expect(offs).toEqual([1550, 1650, 1750, 1850, 1950]);
    // Note-offs beyond the horizon waited for their turn.
    for (const s of out.sent) expect(s.ts! - s.at).toBeLessThanOrEqual(200);
  });

  test('onSent reports every event with its scheduled time', () => {
    const { clock, scheduler, out } = setup();
    const times: number[] = [];
    scheduler.onSent((e) => times.push(e.t));
    scheduler.send(out.port, [1], 1200);
    scheduler.send(out.port, [2], 1250);
    clock.advanceTo(1300);
    expect(times).toEqual([1200, 1250]);
  });
});

describe('MidiClock', () => {
  test('Start, then 24 pulses per quarter at the tempo; Stop ends the pulses', () => {
    const { clock, scheduler, out } = setup();
    const clk = scheduler.midiClock(out.port, { bpm: 120 });
    clk.start(1100);
    clk.stop(1100 + 500 * 4); // four quarters at 120 bpm
    clock.advanceTo(5000);
    expect(out.sent[0]).toMatchObject({ data: [0xfa], ts: 1100 });
    const pulses = out.sent.filter((s) => s.data[0] === 0xf8).map((s) => s.ts!);
    expect(pulses).toHaveLength(96);
    expect(pulses[0]).toBe(1100);
    pulses.forEach((t, i) => expect(t).toBeCloseTo(1100 + (i * 500) / 24, 9));
    expect(out.sent[out.sent.length - 1]).toMatchObject({ data: [0xfc], ts: 3100 });
    expect(clk.position).toBe(96);
    expect(clk.playing).toBe(false);
  });

  test('tempo change at a time: pulses after it use the new interval', () => {
    const { clock, scheduler, out } = setup();
    const clk = scheduler.midiClock(out.port, { bpm: 120 });
    clk.start(1100);
    clk.setTempo(60, 1600); // after one quarter
    clock.advanceTo(2600);
    const pulses = out.sent.filter((s) => s.data[0] === 0xf8).map((s) => s.ts!);
    expect(pulses[24]).toBeCloseTo(1600, 9);
    expect(pulses[25] - pulses[24]).toBeCloseTo(1000 / 24, 9);
    expect(pulses[24] - pulses[23]).toBeCloseTo(500 / 24, 9);
    expect(clk.bpmAt(2000)).toBe(60);
  });

  test('Continue resumes the position; Song Position sets it; runWhileStopped keeps pulses going', () => {
    const { clock, scheduler, out } = setup();
    const clk = scheduler.midiClock(out.port, { bpm: 120, runWhileStopped: true });
    clk.start(1100);
    clk.stop(1600);
    clock.advanceTo(1700);
    expect(clk.position).toBe(24);
    clk.songPosition(16, 1800); // bar 2 in 4/4
    clk.continue(1900);
    clock.advanceTo(2400);
    const spp = out.sent.find((s) => s.data[0] === 0xf2)!;
    expect(spp.data).toEqual([0xf2, 16, 0]);
    // Pulses never stopped: their grid is unbroken, and Continue went out right before a pulse.
    const pulses = out.sent.filter((s) => s.data[0] === 0xf8).map((s) => s.ts!);
    for (let i = 1; i < pulses.length; i++) expect(pulses[i] - pulses[i - 1]).toBeCloseTo(500 / 24, 9);
    const cont = out.sent.findIndex((s) => s.data[0] === 0xfb);
    expect(out.sent[cont + 1].data).toEqual([0xf8]);
    expect(out.sent[cont + 1].ts).toBe(out.sent[cont].ts);
    expect(clk.position).toBeGreaterThan(16 * 6);
  });

  test('sends to several outputs at once', () => {
    const { clock, scheduler, out } = setup();
    const b = recorder(clock);
    scheduler.midiClock([out.port, b.port], { bpm: 100 }).start(1100);
    clock.advanceTo(1600);
    expect(out.sent.length).toBeGreaterThan(10);
    expect(b.sent).toEqual(out.sent);
  });
});

describe('tick sources', () => {
  /** A tick source on the virtual clock that counts how it is driven. */
  function counted(clock: VirtualClock) {
    const inner = clock.ticks();
    const calls = { start: 0, pause: 0, stop: 0 };
    const ticks = {
      start: (ms: number, fn: () => void) => (calls.start++, inner.start(ms, fn)),
      pause: () => (calls.pause++, inner.pause()),
      stop: () => (calls.stop++, inner.stop()),
    };
    return { ticks, calls };
  }

  test('idle pauses the tick source; stop() releases it, at once or once what comes before its time has gone out', () => {
    const clock = new VirtualClock(1000);
    const { ticks, calls } = counted(clock);
    const scheduler = new Scheduler({ clock, ticks });
    const out = recorder(clock);
    scheduler.send(out.port, [1], 1500);
    clock.advanceTo(1400);
    scheduler.send(out.port, [2], 3000);
    clock.advanceTo(4000);
    expect(out.sent.map((s) => s.data[0])).toEqual([1, 2]);
    expect(calls).toEqual({ start: 2, pause: 2, stop: 0 });
    scheduler.stop();
    expect(calls.stop).toBe(1);
    // stop(t) with an event before t still to send: ticking goes on, and the tick source is released afterwards.
    scheduler.send(out.port, [3], 4500);
    scheduler.send(out.port, [4], 4900);
    scheduler.stop(4800);
    expect(calls.stop).toBe(1);
    clock.advanceTo(5000);
    expect(out.sent.map((s) => s.data[0])).toEqual([1, 2, 3]);
    expect(calls).toMatchObject({ pause: 2, stop: 2 });
  });

  test('workerTicks keeps its worker while paused and ends it on stop', () => {
    const workers: { posted: unknown[]; terminated: boolean }[] = [];
    class FakeWorker {
      posted: unknown[] = [];
      terminated = false;
      onmessage: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() {
        workers.push(this);
      }
      postMessage(m: unknown) {
        this.posted.push(m);
      }
      terminate() {
        this.terminated = true;
      }
    }
    vi.stubGlobal('Worker', FakeWorker);
    try {
      const ticks = workerTicks();
      ticks.start(25, () => {});
      ticks.pause();
      ticks.start(25, () => {});
      expect(workers).toHaveLength(1);
      expect(workers[0]).toMatchObject({ posted: [25, 0, 25], terminated: false });
      ticks.stop();
      expect(workers[0].terminated).toBe(true);
      ticks.start(25, () => {});
      expect(workers).toHaveLength(2);
      ticks.stop();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('SimulatedOutput', () => {
  test('delivers in time order even when its timer fires late', () => {
    // A clock whose timers fire 150 ms late, in the order they were set: per-message timers would reorder.
    let t = 0;
    const timers: { at: number; fn: () => void }[] = [];
    const late: TimerClock = { now: () => t, at: (at, fn) => (timers.push({ at: at + 150, fn }), () => {}) };
    const got: number[] = [];
    const out = new SimulatedOutput({ id: 'o', name: 'o', clock: late }, (_d, at) => got.push(at));
    out.send([1], 30);
    out.send([2], 10);
    out.send([3], 20);
    // Fire in the order set, not by time: a busy page runs late timers in whatever order they come due.
    while (timers.length) {
      const next = timers.shift()!;
      t = Math.max(t, next.at);
      next.fn();
    }
    expect(got).toEqual([10, 20, 30]);
  });

  test('a past timestamp goes out at once and keeps its time; clear() drops what waits', () => {
    const clock = new VirtualClock(1000);
    const got: [number, number][] = [];
    const out = new SimulatedOutput({ id: 'o', name: 'o', clock }, (d, at) => got.push([d[0], at]));
    out.send([1], 1200);
    out.send([2], 900);
    out.send([3]);
    expect(got).toEqual([[2, 900], [3, 1000]]);
    out.clear();
    clock.advanceTo(2000);
    expect(got).toHaveLength(2);
  });
});

describe('lognormal and clockTicks', () => {
  test('lognormal draws are positive with the configured median', () => {
    const draw = sampler({ kind: 'lognormal', mu: Math.log(2), sigma: 0.3 }, seededRandom(5));
    const xs = Array.from({ length: 4001 }, draw).sort((a, b) => a - b);
    expect(xs[0]).toBeGreaterThan(0);
    expect(xs[2000]).toBeCloseTo(2, 1);
  });

  test('clockTicks ticks on any TimerClock', () => {
    const clock = new VirtualClock(0);
    const ticks = clockTicks(clock);
    let n = 0;
    ticks.start(25, () => n++);
    clock.advanceTo(100);
    ticks.pause();
    clock.advanceTo(200);
    expect(n).toBe(4);
  });
});
