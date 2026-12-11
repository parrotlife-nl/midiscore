/**
 * Toolbox operation fixtures (proposal §16): each case's builder matches its files, and running the case's step on
 * `<case>.mid` gives the events of `<case>.expected.mid` and the values of `<case>.expected.json`.
 */
import { readMidiFile } from '@miditools/core';
import { describe, expect, test } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { env } from 'node:process';
import { pairNotes } from '../src/notes';
import { runStep } from '../src/ops';
import { stepOptions } from '../src/types';
import { toolboxCases } from './fixtures.build';
import { canon, roundTrip } from './helpers';
import { ctx } from './profiles';

const DIR = decodeURIComponent(new URL('../../../tests/fixtures/toolbox', import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1');
const read = (f: string) => new Uint8Array(readFileSync(`${DIR}/${f}`));
const json = (o: unknown) => new TextEncoder().encode(`${JSON.stringify(o, null, 2)}\n`);

describe.each(Object.entries(toolboxCases))('toolbox/%s', (name, c) => {
  const input = c.input();
  const more = c.more?.() ?? [];
  const expected = c.expected();
  const others = (files: Uint8Array[]) => files.map((b, k) => ({ name: `${name}-${k + 2}`, file: readMidiFile(b).file }));
  const result = runStep([{ name, file: readMidiFile(input).file }, ...others(more)], c.step, ctx);
  const doc = {
    case: name,
    description: c.description,
    source: 'generated',
    expect: {
      op: c.step.op,
      options: stepOptions(c.step),
      notes_total: pairNotes(readMidiFile(input).file).length,
      notes_out: pairNotes(readMidiFile(expected[0]).file).length,
      changed: { min: 1 },
      ...c.expect,
    },
  };

  test('files match the builder', () => {
    if (env.FIXTURES_WRITE) {
      writeFileSync(`${DIR}/${name}.mid`, input);
      writeFileSync(`${DIR}/${name}.expected.mid`, expected[0]);
      writeFileSync(`${DIR}/${name}.expected.json`, json(doc));
      more.forEach((b, k) => writeFileSync(`${DIR}/${name}.input${k + 2}.mid`, b));
    }
    more.forEach((b, k) => expect(read(`${name}.input${k + 2}.mid`)).toEqual(b));
    expect(read(`${name}.mid`)).toEqual(input);
    expect(read(`${name}.expected.mid`)).toEqual(expected[0]);
    expect(JSON.parse(readFileSync(`${DIR}/${name}.expected.json`, 'utf8'))).toEqual(doc);
  });

  test('the operation gives the expected events', () => {
    const disk = readMidiFile(read(`${name}.expected.mid`)).file;
    expect(result.outputs.length).toBe(expected.length);
    expect(canon(roundTrip(result.outputs[0].file))).toEqual(canon(disk));
    result.outputs.forEach((o, i) => expect(canon(roundTrip(o.file)), o.name).toEqual(canon(readMidiFile(expected[i]).file)));
  });

  test('the operation gives the expected values', () => {
    const want = JSON.parse(readFileSync(`${DIR}/${name}.expected.json`, 'utf8')).expect as Record<string, unknown>;
    const r = readMidiFile(read(`${name}.mid`)).file;
    const disk = more.map((_, k) => read(`${name}.input${k + 2}.mid`));
    expect(runStep([{ name, file: r }, ...others(disk)], { op: want.op as string, ...(want.options as object) }, ctx).changed).toBeGreaterThanOrEqual((want.changed as { min: number }).min);
    expect(pairNotes(r).length).toBe(want.notes_total);
    expect(pairNotes(result.outputs[0].file).length).toBe(want.notes_out);
    if (want.warnings) expect(result.warnings).toEqual(want.warnings);
    if (want.outputs) expect(result.outputs.map((o) => ({ name: o.name, notes: pairNotes(o.file).length }))).toEqual(want.outputs);
  });
});
