/** The .mtrun file (envelope, refusal of other files and versions, re-analysis on import) and the samples CSV. */
import { describe, expect, test } from 'vitest';
import { comparisonFile, MtrunError, parseMtrun, runFile, samplesCsv } from '../src/files';
import type { Run } from '../src/types';
import { CASES } from './cases/cases';

async function caseRun(name: string, setupName = 'Direct'): Promise<Run> {
  const o = await CASES.find((c) => c.name === name)!.run();
  return {
    id: `${name}-${setupName}`,
    test: o.test,
    settings: { length: 'default' },
    setupId: setupName,
    setupName,
    ports: {},
    browser: 'Chrome 140',
    floor: { inputMs: 0.001, outputMs: 0.001 },
    date: '2026-12-01T10:00:00.000Z',
    durationMs: o.durationMs,
    stoppedEarly: o.stoppedEarly,
    hiddenDuringRun: false,
    raw: o.raw,
    result: o.result,
    judgement: o.judgement,
  };
}

describe('.mtrun', () => {
  test('a run round-trips with the envelope and is analysed again on import', async () => {
    const run = await caseRun('loopback-2ms');
    const doc = runFile(run, new Date('2026-12-02T00:00:00Z'));
    expect(doc).toMatchObject({ app: 'miditools', kind: 'timing-run', schemaVersion: 1, created: '2026-12-02T00:00:00.000Z' });
    // A stale result in the file is replaced by the analysis of its raw timestamps.
    const stale = { ...doc, run: { ...run, result: { ...run.result, median: 99 } as Run['result'] } };
    const back = parseMtrun(JSON.stringify(stale));
    expect(back.kind).toBe('timing-run');
    expect(back.runs[0]!.result).toEqual(run.result);
    expect(back.runs[0]!.raw).toEqual(run.raw);
  });

  test('a comparison keeps its runs in order', async () => {
    const runs = [await caseRun('loopback-2ms'), await caseRun('loopback-7ms-heavy-tail', 'Hub')];
    const back = parseMtrun(JSON.stringify(comparisonFile(runs)));
    expect(back.kind).toBe('timing-comparison');
    expect(back.runs.map((r) => r.setupName)).toEqual(['Direct', 'Hub']);
  });

  test('other files and versions are refused with a clear message', () => {
    const msg = (text: string) => {
      try {
        parseMtrun(text);
      } catch (e) {
        expect(e).toBeInstanceOf(MtrunError);
        return (e as Error).message;
      }
      throw new Error('not refused');
    };
    expect(msg('not json')).toMatch(/not JSON/);
    expect(msg('{"app":"other"}')).toBe('This file is not a Miditools file.');
    expect(msg('{"app":"miditools","kind":"score-project","schemaVersion":1}')).toMatch(/“score-project” file, not a Timing run/);
    expect(msg('{"app":"miditools","kind":"timing-run","schemaVersion":2,"run":{}}')).toMatch(/format version 2; this version of Timing reads version 1 only/);
    expect(msg('{"app":"miditools","kind":"timing-comparison","schemaVersion":1,"runs":[{"id":"x"}]}')).toMatch(/damaged/);
  });
});

describe('CSV', () => {
  test('one row per ping with a header, in ms', async () => {
    const run = await caseRun('loopback-2ms');
    const lines = samplesCsv([{ label: 'A', run }])!.trim().split('\n');
    expect(lines[0]).toBe('ping,sent_ms,returned_ms,round_trip_ms,note,velocity');
    expect(lines).toHaveLength(1 + (run.raw!.kind === 'pings' ? run.raw!.pings.length : 0));
    expect(Number(lines[1]!.split(',')[3])).toBeCloseTo(2, 0);
  });

  test('clock pulses, and a comparison with run and setup columns', async () => {
    const run = await caseRun('perfect-clock');
    const one = samplesCsv([{ label: 'A', run }])!.split('\n');
    expect(one[0]).toBe('pulse,time_ms,interval_ms');
    expect(one[2]).toMatch(/^2,20\.833,20\.833$/);
    const two = samplesCsv([{ label: 'A Direct', run }, { label: 'B Hub', run: { ...run, setupName: 'Hub' } }])!.split('\n');
    expect(two[0]).toBe('run,setup,pulse,time_ms,interval_ms');
    expect(two.some((l) => l.startsWith('B Hub,Hub,'))).toBe(true);
  });
});
