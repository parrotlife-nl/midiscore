// @vitest-environment jsdom
/**
 * Device hints from profiles (Timing §12), the clock card's tempo windows and transport log (§6.1), and the local
 * setup model (Core spec §4.3).
 */
import { join } from 'node:path';
import { newSetup, profileLoader, type ProfileIndexEntry } from '@miditools/core';
import { describe, expect, test } from 'vitest';
import { publishedFiles } from '../../../scripts/profiles';
import { DeviceHints, hintLines, profileForPort } from '../src/hints';
import { importedSetup, runChange } from '../src/setup';
import type { ClockStabilityResult, Run, TestResult } from '../src/types';
import { clockDetails, reportCard } from '../src/ui/report';

const entry = (id: string, model: string, timing = true): ProfileIndexEntry => ({
  id,
  manufacturer: 'Maker',
  model,
  file: `${id}.json`,
  known: { notes: false, controls: false, voices: false, engine: false, sequencer: false, storage: false, timing },
  todo: 0,
});

/** The profiles as the site publishes them, served from memory. */
function realLoader() {
  const files = publishedFiles(join(__dirname, '../../../profiles'));
  return profileLoader({
    base: '/p/',
    fetch: async (url) => {
      const body = files.get(url.slice('/p/'.length));
      return { ok: body !== undefined, status: body === undefined ? 404 : 200, json: async () => JSON.parse(body!) };
    },
  });
}

describe('device hints', () => {
  test('the longest model in the port name wins; profiles without timing data and very short models are skipped', () => {
    const entries = [entry('tr8', 'TR-8'), entry('tr8s', 'TR-8S'), entry('xd', 'XD'), entry('deluge', 'Deluge', false)];
    expect(profileForPort('TR-8S MIDI 1', entries)?.id).toBe('tr8s');
    expect(profileForPort('TR-8 (port 2)', entries)?.id).toBe('tr8');
    expect(profileForPort('minilogue XD', entries)).toBeNull();
    expect(profileForPort('Deluge', entries)).toBeNull();
    expect(profileForPort('Scarlett 18i8 USB', entries)).toBeNull();
  });

  test('each test gets the lines that matter to it, without TODO placeholders', () => {
    const t = { follow_clock: 'Clock: sync in.', send_notes: 'It cannot.', ports: 'Use port 1.', hints: ['Turn off auto power off.', 'TODO: menu path.'] };
    expect(hintLines('clock-follow', t)).toEqual(['Following clock: Clock: sync in.', 'Sending notes: It cannot.', 'Ports: Use port 1.', 'Turn off auto power off.']);
    expect(hintLines('clock-stability', t)).toEqual(['Ports: Use port 1.', 'Turn off auto power off.']);
    expect(hintLines('round-trip', { follow_clock: 'x', hints: ['TODO: later'] })).toEqual([]);
    expect(hintLines('self-test', t)).toEqual([]);
    expect(hintLines('own-clock', t)).toEqual([]);
  });

  test('real profiles: the TR-8S and minilogue xd ports bring their hints, an interface port none', async () => {
    const hints = new DeviceHints(realLoader());
    const follow = await hints.forPorts('clock-follow', [{ name: 'TR-8S' }, { name: 'minilogue xd MIDI OUT' }, { name: 'Scarlett 18i8 USB' }]);
    expect(follow.map((d) => d.device)).toEqual(['Roland TR-8S', 'KORG minilogue xd']);
    expect(follow[0]!.lines[0]).toMatch(/^Following clock: /);
    expect(follow[1]!.port).toBe('minilogue xd MIDI OUT');
    expect(await hints.forPorts('clock-stability', [{ name: 'Scarlett 18i8 USB' }])).toEqual([]);
  });

  test('a profile index that cannot be loaded leaves only the generic hints', async () => {
    const hints = new DeviceHints(profileLoader({ base: '/none/', fetch: async () => ({ ok: false, status: 404, json: async () => null }) }));
    const err = console.error;
    console.error = () => {};
    try {
      expect(await hints.forPorts('clock-follow', [{ name: 'TR-8S' }])).toEqual([]);
    } finally {
      console.error = err;
    }
  });
});

const clockResult = (windows: [number, number][]): ClockStabilityResult => ({
  test: 'clock-stability',
  pulses: 1000,
  dropped: 0,
  extra: 0,
  intervalJitter: { p50: 0.1, p99: 0.3, max: 0.4, medianInterval: 20.833 },
  phaseJitter: { p50: 0.1, p99: 0.3, max: 0.4 },
  bpm: 120,
  tempoWindows: windows,
  residuals: [],
  intervals: [],
});

const run = (result: TestResult, raw: Run['raw'] = null): Run => ({
  id: 'r',
  test: result.test,
  settings: { length: 'default' },
  setupId: 's',
  setupName: 'Studio',
  ports: {},
  browser: 'Chrome 140',
  floor: { inputMs: 0.001 },
  date: '2026-12-01T10:00:00.000Z',
  durationMs: 30_000,
  stoppedEarly: false,
  hiddenDuringRun: false,
  raw,
  result,
  judgement: null,
});

describe('clock details', () => {
  test('tempo per window, the drift between the first and last window, and the transport log', () => {
    const raw = { kind: 'clock' as const, pulses: [1000, 1020.8], transport: [{ t: 990, type: 'start' as const }, { t: 999.9996, type: 'start' as const }, { t: 21_000, type: 'stop' as const }, { t: 22_500.4, type: 'continue' as const }] };
    const el = reportCard(run(clockResult([[0, 120], [10_000, 120.006], [20_000, 120.012]]), raw), {}).el;
    const text = el.querySelector('details')!.textContent!;
    expect(text).toContain('Tempo per 10 s window');
    expect(text).toContain('from 0:10120.006 BPM');
    expect(el.querySelector('.drift-line')!.textContent).toBe('Drift: from 120.000 to 120.012 BPM between the first and the last window (+100 ppm).');
    const rows = [...el.querySelectorAll('caption')].find((c) => c.textContent!.startsWith('Start, Stop'))!.closest('table')!.querySelectorAll('tr');
    expect([...rows].map((r) => r.textContent)).toEqual(['Start-0.010 s', 'Start0.000 s', 'Stop20.000 s', 'Continue21.500 s']);
  });

  test('one window has no drift line; a run without transport says so; other tests add nothing', () => {
    const nodes = clockDetails(run(clockResult([[0, 120]]), { kind: 'clock', pulses: [0], transport: [] }));
    expect(nodes.map((n) => n.className)).toEqual(['data kv-table', 'dim small transport-none']);
    expect(clockDetails(run({ ...clockResult([]), test: 'own-clock' }))).toEqual([]);
    expect(clockDetails(run({ test: 'round-trip', sent: 0, lost: 0, unmatched: 0, median: 0, p99: 0, min: 0, max: 0, spread: 0, loadPerSecond: 0, delays: [] }))).toEqual([]);
  });
});

describe('setup model', () => {
  const rt = (median: number, sent: number, lost: number): TestResult => ({ test: 'round-trip', sent, lost, unmatched: 0, median, p99: median, min: median, max: median, spread: 0, loadPerSecond: 0, delays: [] });
  const apply = (r: Run, s = newSetup('Studio')) => (runChange(r)?.(s), s);

  test('a valid round trip sets the setup’s latency; a hidden or fully lost one tells nothing', () => {
    expect(apply(run(rt(7.2, 100, 1))).roundTripMs).toBe(7.2);
    expect(runChange({ ...run(rt(3, 100, 0)), hiddenDuringRun: true })).toBeNull();
    expect(runChange(run(rt(0, 100, 100)))).toBeNull();
    expect(runChange(run(clockResult([])))).toBeNull();
  });

  test('a valid self-test sets the floor and the browser', () => {
    const self: TestResult = { test: 'self-test', input: { floorMs: 0.1 } as never, output: { floorMs: 0.6 } as never };
    const s = apply({ ...run(self), browser: 'Edge 140' });
    expect(s.floor).toEqual({ inputMs: 0.1, outputMs: 0.6 });
    expect(s.browser).toBe('Edge 140');
  });

  test('an imported run brings its setup, in core’s shape', () => {
    const r = { ...run(clockResult([])), setupId: 'abc', setupName: 'Live rig', ports: { input: { id: 'i', name: 'TR-8S' } } };
    expect(importedSetup(r)).toMatchObject({ id: 'abc', name: 'Live rig', description: 'Imported', ports: { input: { id: 'i', name: 'TR-8S' } }, browser: 'Chrome 140', devices: [], floor: { inputMs: 0.001 } });
  });
});
