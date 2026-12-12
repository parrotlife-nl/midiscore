import { beforeEach, describe, expect, test } from 'vitest';
import * as F from '../../../tests/fixtures/build';
import { channelsOf, file, run } from '../../../tests/helpers';
import { schemaProblems } from '@miditools/core';
import { defaultSettings } from '@miditools/notation';
import { installFakeIndexedDB } from '../../../tests/fake-indexeddb';
import { autosave, loadAutosave, makeProject, parseProject, type Project } from '../src/project';
import type { ScoreChannel } from '../src/devices';

function project(): Project {
  const raw = file(F.smf([60, 64, 67].map((p, i) => ({ ch: 0, p, on: i * 480, len: 470 }))));
  const { score } = run(raw);
  return makeProject(raw, channelsOf(raw), defaultSettings(), true, score);
}

describe('.mtproj project file', () => {
  beforeEach(() => {
    installFakeIndexedDB();
  });

  test('has the Miditools envelope and matches its schema', () => {
    const p = project();
    expect(p).toMatchObject({ app: 'miditools', kind: 'score-project', schemaVersion: 1 });
    expect(schemaProblems(JSON.parse(JSON.stringify(p)), 'mtproj.schema.json')).toEqual([]);
    expect(schemaProblems(JSON.parse(JSON.stringify(p)), 'envelope.schema.json')).toEqual([]);
  });

  test('round-trips through JSON unchanged', () => {
    const p = project();
    expect(parseProject(JSON.stringify(p))).toEqual(JSON.parse(JSON.stringify(p)));
    const empty = makeProject(null, [], defaultSettings(), false, null);
    expect(parseProject(JSON.stringify(empty))).toEqual(JSON.parse(JSON.stringify(empty)));
  });

  test('a voice’s device (§5.2) passes the schema and survives saving and opening', () => {
    const p = project();
    const channels: ScoreChannel[] = p.channels;
    channels[0].device = 'tr8s';
    const json = JSON.stringify(p);
    expect(schemaProblems(JSON.parse(json), 'mtproj.schema.json')).toEqual([]);
    expect((parseProject(json).channels as ScoreChannel[])[0].device).toBe('tr8s');
  });

  test('refuses other kinds, versions and old formats with a clear message', () => {
    const p = JSON.parse(JSON.stringify(project()));
    expect(() => parseProject('not json')).toThrow(/not JSON/);
    expect(() => parseProject(JSON.stringify({ ...p, kind: 'timing-run' }))).toThrow(/timing-run file, not a Score project/);
    expect(() => parseProject(JSON.stringify({ ...p, schemaVersion: 2 }))).toThrow(/schema version 2.*version 1 only/);
    expect(() => parseProject(JSON.stringify({ format: 'midiscore-project', schemaVersion: 1 }))).toThrow(/not a Miditools file/);
    expect(() => parseProject(JSON.stringify({ ...p, score: { ...p.score, schemaVersion: 9 } }))).toThrow(/model version 9/);
    expect(() => parseProject(JSON.stringify({ ...p, channels: 'x' }))).toThrow(/damaged/);
  });

  test('auto-saves to and restores from the shared storage', async () => {
    expect(await loadAutosave()).toEqual({ project: null });
    const p = project();
    await autosave(p);
    expect((await loadAutosave()).project).toEqual(JSON.parse(JSON.stringify(p)));
  });

  test('an auto-save of another version is not restored, with a notice', async () => {
    const { storePut } = await import('@miditools/core');
    await storePut('score', 'current', JSON.stringify({ ...project(), schemaVersion: 7 }));
    const r = await loadAutosave();
    expect(r.project).toBeNull();
    expect(r.notice).toMatch(/not restored.*version 7/);
  });
});
