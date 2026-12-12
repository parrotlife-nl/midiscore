/** The analysis worker's message loop (proposal §14), run in-process with a stand-in for the worker scope and fake timers. */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { analyzeEvents, fileToInputs, type FromWorker, type ToWorker } from '../src/engine';
import { ROOT } from './helpers';

const events = fileToInputs(new Uint8Array(readFileSync(`${ROOT}/tests/fixtures/midas/a01-straight-128.mid`)), { clock: true, port: 'file', startMs: 0 });

let posted: FromWorker[];
let send: (msg: ToWorker) => void;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] });
  posted = [];
  const scope: { onmessage: ((e: MessageEvent<ToWorker>) => void) | null; postMessage(m: FromWorker): void } = {
    onmessage: null,
    postMessage: (m) => posted.push(m),
  };
  vi.stubGlobal('self', scope);
  // A fresh module per test: the worker keeps its engine and timer at module level, as a real worker does.
  vi.resetModules();
  await import('../src/engine/worker');
  send = (msg) => scope.onmessage!({ data: msg } as MessageEvent<ToWorker>);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('analysis worker', () => {
  test('input brings snapshots about ten times a second, which stop two seconds after the last input', () => {
    send({ type: 'input', events: events.slice(0, 200) });
    expect(posted).toEqual([]);
    vi.advanceTimersByTime(1000);
    expect(posted.length).toBe(10);
    expect(posted.every((m) => m.type === 'snapshot')).toBe(true);
    vi.advanceTimersByTime(1500);
    const settled = posted.length;
    vi.advanceTimersByTime(3000);
    expect(posted.length).toBe(settled);
    // The tick at 2100 ms is the first past the 2 s idle limit: it posts, then stops the timer.
    expect(settled).toBe(21);
  });

  test('new input during the idle wait extends it, and input after the stop starts the snapshots again', () => {
    send({ type: 'input', events: events.slice(0, 100) });
    vi.advanceTimersByTime(1500);
    send({ type: 'input', events: events.slice(100, 200) });
    vi.advanceTimersByTime(1500);
    // Still posting 3 s after the first input, because the second one reset the idle wait.
    const mid = posted.length;
    vi.advanceTimersByTime(100);
    expect(posted.length).toBe(mid + 1);
    vi.advanceTimersByTime(5000);
    const stopped = posted.length;
    vi.advanceTimersByTime(1000);
    expect(posted.length).toBe(stopped);
    send({ type: 'input', events: events.slice(200, 300) });
    vi.advanceTimersByTime(500);
    expect(posted.length).toBe(stopped + 5);
  });

  test("a snapshot's time runs on from the latest input, on the page's clock", () => {
    const chunk = events.slice(0, 200);
    send({ type: 'input', events: chunk });
    vi.advanceTimersByTime(300);
    const last = posted[posted.length - 1];
    expect(last.type).toBe('snapshot');
    expect(last.snapshot.t).toBeCloseTo(chunk[chunk.length - 1].t + 300, 0);
  });

  test('an empty input starts nothing', () => {
    send({ type: 'input', events: [] });
    vi.advanceTimersByTime(1000);
    expect(posted).toEqual([]);
  });

  test('new options post a snapshot at once', () => {
    send({ type: 'options', options: { window: '4' } });
    expect(posted.length).toBe(1);
    expect(posted[0].type).toBe('snapshot');
  });

  test('reset clears the analysis and posts an empty snapshot at time 0', () => {
    send({ type: 'input', events });
    vi.advanceTimersByTime(200);
    expect(posted[posted.length - 1].snapshot.tempo.bpm).not.toBeNull();
    send({ type: 'reset' });
    const after = posted[posted.length - 1];
    expect(after.snapshot.t).toBe(0);
    expect(after.snapshot.tempo.bpm).toBeNull();
  });

  test('a file is analysed whole and answered once, as analyzeEvents gives it', () => {
    send({ type: 'analyze-file', events, options: { window: 'all' } });
    expect(posted.length).toBe(1);
    expect(posted[0].type).toBe('file-result');
    expect(posted[0].snapshot).toEqual(analyzeEvents(events, { window: 'all' }));
    vi.advanceTimersByTime(1000);
    expect(posted.length).toBe(1);
  });
});
