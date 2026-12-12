/**
 * Every bars and markers file the Analyzer writes matches profiles/schemas/analyzer-{bars,markers}.schema.json, the
 * contract for other readers (Core spec §5.2). Checked on the real exports of every MIDAS fixture, so a field the
 * analysis only fills for some music (a 7/8 meter, two ports, no key yet) is covered too.
 */
import { describe, expect, test } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { schemaProblems } from '@miditools/core';
import { analyzeEvents, fileToInputs, type Snapshot } from '../src/engine';
import { barFigures, barsExport, barsJson } from '../src/export/bars';
import { markersExport, markersJson } from '../src/export/files';
import { timeline } from '../src/export/midi';
import { Markers, type Marker } from '../src/ui/markers';
import { ROOT, stream } from './helpers';

const DIR = `${ROOT}/tests/fixtures/midas`;
const FIXTURES = readdirSync(DIR).filter((f) => f.endsWith('.mid')).map((f) => f.slice(0, -4));
const CREATED = new Date('2026-12-12T10:00:00Z');
const events = (name: string) => fileToInputs(new Uint8Array(readFileSync(`${DIR}/${name}.mid`)), { clock: true, port: 'file', startMs: 1234.567 });
// The app takes the bar grid from the live snapshot; the whole-file result gives the same grid for a file played through.
const t0 = (s: Snapshot, e: ReturnType<typeof events>) => timeline(e, { grid: s.grid, meter: s.meter, bpm: s.tempo.bpm }).t0;
/** Every marker written, so the last test can check the files covered markers with and without a key. */
const written: Marker[] = [];

describe('exports match their schemas', () => {
  test('the fixtures are found', () => {
    expect(FIXTURES.length).toBeGreaterThan(20);
  });

  test.each(FIXTURES)('bars of %s', (name) => {
    const e = events(name);
    const x = barsExport(barFigures(e, {}), t0(analyzeEvents(e), e), `${name}.mid`, CREATED);
    expect(schemaProblems(JSON.parse(barsJson(x)), 'analyzer-bars.schema.json')).toEqual([]);
  });

  test.each(FIXTURES)('markers of %s', (name) => {
    const e = events(name);
    // Markers dropped while the file plays, from the first bars (little known yet) to the end.
    const first = e[0].t;
    const last = e[e.length - 1].t;
    const run = stream(e, {}, [1, 2, 3, 4, 5, 6, 7].map((i) => first + ((last - first) * i) / 8));
    const markers = new Markers();
    for (const snap of [...run.marks, run.final]) markers.drop(snap);
    // A marker needs a bar position; a fixture that never gives one would check nothing.
    expect(markers.list.length).toBeGreaterThan(0);
    markers.setNote(1, 'a note, with "quotes"');
    expect(markers.list[0].note).toBe('a note, with "quotes"');
    const x = markersExport(markers.list, first, `${name}.mid`, CREATED);
    expect(schemaProblems(JSON.parse(markersJson(x)), 'analyzer-markers.schema.json')).toEqual([]);
    written.push(...markers.list);
  });

  test('the markers covered snapshots with and without a key', () => {
    expect(written.some((m) => m.snapshot.key.best)).toBe(true);
    expect(written.some((m) => !m.snapshot.key.best)).toBe(true);
    // A marker needs a bar position, and a position needs a meter: every marker carries one.
    expect(written.every((m) => m.snapshot.meter)).toBe(true);
  });

  test('an export with no bars or no markers matches too', () => {
    expect(schemaProblems(JSON.parse(barsJson(barsExport([], 0, 'empty', CREATED))), 'analyzer-bars.schema.json')).toEqual([]);
    expect(schemaProblems(JSON.parse(markersJson(markersExport([], 0, 'empty', CREATED))), 'analyzer-markers.schema.json')).toEqual([]);
  });
});
