import { describe, expect, test } from 'vitest';
import { exchangeSysex, SysexTimeoutError, VirtualClock, type MidiInputPort, type MidiMessage, type MidiOutputPort } from '../src/index';

/** Ports that record what is sent and when, count their listeners, and let a test answer by hand. */
function fakePorts(clock: VirtualClock) {
  const listeners = new Set<(m: MidiMessage) => void>();
  const sent: { t: number; data: number[] }[] = [];
  const input = {
    id: 'in', name: 'in', direction: 'input',
    addListener(fn: (m: MidiMessage) => void) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  } as unknown as MidiInputPort;
  const output = { id: 'out', name: 'out', direction: 'output', send: (d: ArrayLike<number>) => sent.push({ t: clock.now(), data: Array.from(d) }) } as unknown as MidiOutputPort;
  const reply = (...data: number[]) => [...listeners].forEach((fn) => fn({ data: Uint8Array.from(data), timeStamp: clock.now() } as MidiMessage));
  return { ports: { input, output }, sent, reply, listening: () => listeners.size };
}

const REQ = [0xf0, 0x7e, 0x7f, 0x06, 0x01, 0xf7];
const ANSWER = [0xf0, 0x7e, 0x10, 0x06, 0x02, 0xf7];

/** Lets queued promise callbacks run between clock steps. */
const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};
async function step(clock: VirtualClock, ms: number) {
  await flush();
  clock.advance(ms);
  await flush();
}

describe('exchangeSysex', () => {
  test('removes its listener on every path: answered, timed out, send failed, aborted', async () => {
    const clock = new VirtualClock();
    const f = fakePorts(clock);
    const ok = exchangeSysex(f.ports, REQ, { clock });
    await step(clock, 0);
    expect(f.listening()).toBe(1);
    f.reply(...ANSWER);
    await expect(ok).resolves.toHaveLength(1);
    expect(f.listening()).toBe(0);

    const late = exchangeSysex(f.ports, REQ, { clock, timeoutMs: 100 });
    await step(clock, 0);
    await step(clock, 100);
    await expect(late).rejects.toBeInstanceOf(SysexTimeoutError);
    expect(f.listening()).toBe(0);

    const broken = { input: f.ports.input, output: { ...f.ports.output, send: () => { throw new Error('port closed'); } } as MidiOutputPort };
    const failed = exchangeSysex(broken, REQ, { clock });
    await step(clock, 0);
    await expect(failed).rejects.toThrow('port closed');
    expect(f.listening()).toBe(0);

    const ac = new AbortController();
    const stopped = exchangeSysex(f.ports, REQ, { clock, signal: ac.signal });
    await step(clock, 0);
    expect(f.listening()).toBe(1);
    ac.abort();
    await expect(stopped).rejects.toMatchObject({ name: 'AbortError' });
    expect(f.listening()).toBe(0);
  });

  test('paces requests per output port, across calls; other ports are not held up', async () => {
    const clock = new VirtualClock();
    const a = fakePorts(clock);
    const b = fakePorts(clock);
    const first = exchangeSysex(a.ports, REQ, { clock, count: 0, paceMs: 50 });
    await step(clock, 0);
    await first;
    const second = exchangeSysex(a.ports, REQ, { clock, count: 0, paceMs: 50 });
    const other = exchangeSysex(b.ports, REQ, { clock, count: 0, paceMs: 50 });
    await step(clock, 0);
    await other;
    expect(b.sent.map((s) => s.t)).toEqual([0]);
    expect(a.sent).toHaveLength(1);
    await step(clock, 50);
    await second;
    expect(a.sent.map((s) => s.t)).toEqual([0, 50]);
  });

  test('runs one exchange at a time per output, so answers never go to the wrong request', async () => {
    const clock = new VirtualClock();
    const f = fakePorts(clock);
    const one = exchangeSysex(f.ports, [0xf0, 0x01, 0xf7], { clock });
    const two = exchangeSysex(f.ports, [0xf0, 0x02, 0xf7], { clock });
    await step(clock, 0);
    // the second request waits until the first is answered
    expect(f.sent.map((s) => s.data[1])).toEqual([1]);
    expect(f.listening()).toBe(1);
    f.reply(0xf0, 0x11, 0xf7);
    expect(Array.from((await one)[0].data)).toEqual([0xf0, 0x11, 0xf7]);
    await step(clock, 0);
    expect(f.sent.map((s) => s.data[1])).toEqual([1, 2]);
    f.reply(0xf0, 0x22, 0xf7);
    expect(Array.from((await two)[0].data)).toEqual([0xf0, 0x22, 0xf7]);
  });

  test('a queued exchange that is aborted never sends, and the queue goes on after a failure', async () => {
    const clock = new VirtualClock();
    const f = fakePorts(clock);
    const ac = new AbortController();
    const first = exchangeSysex(f.ports, [0xf0, 0x01, 0xf7], { clock, timeoutMs: 100 });
    const queued = exchangeSysex(f.ports, [0xf0, 0x02, 0xf7], { clock, signal: ac.signal });
    const third = exchangeSysex(f.ports, [0xf0, 0x03, 0xf7], { clock });
    ac.abort();
    await step(clock, 0);
    await step(clock, 100);
    await expect(first).rejects.toBeInstanceOf(SysexTimeoutError);
    await expect(queued).rejects.toMatchObject({ name: 'AbortError' });
    await step(clock, 0);
    expect(f.sent.map((s) => s.data[1])).toEqual([1, 3]);
    f.reply(...ANSWER);
    await expect(third).resolves.toHaveLength(1);
  });

  test('an already aborted signal rejects without sending', async () => {
    const clock = new VirtualClock();
    const f = fakePorts(clock);
    const p = exchangeSysex(f.ports, REQ, { clock, signal: AbortSignal.abort() });
    await step(clock, 0);
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(f.sent).toEqual([]);
  });
});
