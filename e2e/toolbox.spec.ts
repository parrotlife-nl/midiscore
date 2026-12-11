import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { parseMidi, writeMidi, type MidiEvent } from 'midi-file';

/** Four quarter notes on C4–G4, one exact duplicate of the first and one note that is never released. */
function faulty(): Buffer {
  const on = (deltaTime: number, noteNumber: number): MidiEvent => ({ deltaTime, type: 'noteOn', channel: 0, noteNumber, velocity: 90 });
  const off = (deltaTime: number, noteNumber: number): MidiEvent => ({ deltaTime, type: 'noteOff', channel: 0, noteNumber, velocity: 0 });
  const meta: MidiEvent[] = [
    { deltaTime: 0, meta: true, type: 'setTempo', microsecondsPerBeat: 500000 },
    { deltaTime: 0, meta: true, type: 'timeSignature', numerator: 4, denominator: 4, metronome: 24, thirtyseconds: 8 },
    { deltaTime: 0, meta: true, type: 'endOfTrack' },
  ];
  const notes: MidiEvent[] = [
    { deltaTime: 0, meta: true, type: 'trackName', text: 'Lead' },
    on(0, 60), on(0, 60), off(480, 60), off(0, 60),
    on(0, 62), off(480, 62), on(0, 64), off(480, 64), on(0, 67), off(480, 67),
    on(0, 72), // stuck
    { deltaTime: 960, meta: true, type: 'endOfTrack' },
  ];
  return Buffer.from(writeMidi({ header: { format: 1, numTracks: 2, ticksPerBeat: 480 }, tracks: [meta, notes] }));
}

test('opens a file, fixes a problem, transposes, undoes, redoes and exports', async ({ page }) => {
  await page.goto('/toolbox/');
  await expect(page).toHaveTitle('Toolbox · Miditools');
  await expect(page.getByRole('heading', { name: 'Open a MIDI file to inspect it' })).toBeVisible();

  await page.getByLabel('Open MIDI files').setInputFiles({ name: 'faulty.mid', mimeType: 'audio/midi', buffer: faulty() });
  await expect(page.locator('#status')).toContainText('Opened faulty.mid');
  const summary = page.getByRole('region', { name: 'Summary' });
  await expect(summary.getByLabel('Notes', { exact: true })).toHaveText(/^\d+$/);
  await expect(page.locator('#roll')).toBeVisible();

  const steps = page.getByRole('list', { name: 'Steps' });
  const fix = page.getByRole('region', { name: 'Problems' }).getByRole('button', { name: /^Fix:/ }).first();
  await expect(fix).toBeVisible();
  await fix.click();
  await expect(steps.getByRole('listitem')).toHaveCount(1);

  await page.getByRole('button', { name: 'Transpose', exact: true }).click();
  const form = page.getByRole('region', { name: 'Transpose options' });
  await form.getByRole('spinbutton').first().fill('12');
  await expect(page.getByRole('status', { name: 'Preview' })).not.toBeEmpty();
  await form.getByRole('button', { name: 'Apply' }).click();
  await expect(steps.getByRole('listitem')).toHaveCount(2);
  await expect(steps).toContainText('Transpose');

  await page.keyboard.press('Control+z');
  await expect(steps.getByRole('listitem')).toHaveCount(1);
  await page.keyboard.press('Control+Shift+z');
  await expect(steps.getByRole('listitem')).toHaveCount(2);

  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export', exact: true }).click()]);
  expect(dl.suggestedFilename()).toBe('faulty-edited.mid');
  const out = parseMidi(readFileSync((await dl.path())!));
  const pitches = out.tracks.flat().flatMap((e) => (e.type === 'noteOn' && e.velocity > 0 ? [e.noteNumber] : []));
  expect(pitches.length).toBeGreaterThan(0);
  expect(Math.min(...pitches)).toBe(72); // C4 moved up an octave

  await page.locator('#status').getByRole('link', { name: 'Miditools' }).click();
  await expect(page).toHaveURL(/\/$/);
});

test('saves two steps as a recipe and runs it as a batch on two files, with a failing file reported', async ({ page }) => {
  await page.goto('/toolbox/');
  await page.getByLabel('Open MIDI files').setInputFiles({ name: 'faulty.mid', mimeType: 'audio/midi', buffer: faulty() });
  await expect(page.locator('#status')).toContainText('Opened faulty.mid');

  const steps = page.getByRole('list', { name: 'Steps' });
  await page.getByRole('region', { name: 'Problems' }).getByRole('button', { name: /^Fix:/ }).first().click();
  await page.getByRole('button', { name: 'Transpose', exact: true }).click();
  const form = page.getByRole('region', { name: 'Transpose options' });
  await form.getByRole('spinbutton').first().fill('5');
  await form.getByRole('button', { name: 'Apply' }).click();
  await expect(steps.getByRole('listitem')).toHaveCount(2);

  await page.getByRole('button', { name: 'Save as recipe' }).click();
  const save = page.getByRole('form', { name: 'Save as recipe' });
  await expect(save).toContainText('Hand edits are left out');
  await save.getByLabel('Recipe name').fill('Fix and lift');
  await save.getByRole('button', { name: 'Save recipe' }).click();
  await expect(page.getByRole('list', { name: 'Recipe list' })).toContainText('Fix and lift');

  await page.getByLabel('Open MIDI files').setInputFiles({ name: 'second.mid', mimeType: 'audio/midi', buffer: faulty() });
  await expect(page.locator('#status')).toContainText('Opened second.mid');

  await page.getByRole('button', { name: 'Batch…' }).click();
  const batch = page.getByRole('region', { name: 'Batch' });
  await batch.getByLabel('Recipe').selectOption({ label: 'Fix and lift' });
  await page.getByLabel('Add files to the batch').setInputFiles({ name: 'broken.mid', mimeType: 'audio/midi', buffer: Buffer.from('not a midi file') });
  await expect(batch.getByRole('list', { name: 'Batch files' }).getByRole('listitem')).toHaveCount(3);

  await batch.getByRole('button', { name: 'Dry run' }).click();
  await expect(batch.getByRole('region', { name: 'Dry run' })).toContainText('faulty-fix-and-lift.mid');

  await batch.getByRole('button', { name: 'Run', exact: true }).click();
  const report = batch.getByRole('region', { name: 'Batch report' });
  await expect(report).toContainText('second-fix-and-lift.mid');
  await expect(report.getByRole('row').filter({ hasText: 'broken.mid' })).toContainText('Failed');
  await expect(report).toContainText('1 of 3 file(s) failed');
  if (process.env.TOOLBOX_SHOT) await page.screenshot({ path: process.env.TOOLBOX_SHOT });

  const [dl] = await Promise.all([page.waitForEvent('download'), report.getByRole('button', { name: 'Download ZIP' }).click()]);
  expect(dl.suggestedFilename()).toMatch(/\.zip$/);
  const zip = readFileSync((await dl.path())!);
  expect(zip.subarray(0, 2).toString('latin1')).toBe('PK');
});

test('edits a starter recipe and runs it on the open file with an asked value', async ({ page }) => {
  await page.goto('/toolbox/');
  await page.getByLabel('Open MIDI files').setInputFiles({ name: 'faulty.mid', mimeType: 'audio/midi', buffer: faulty() });
  await page.getByRole('list', { name: 'Recipe list' }).getByRole('button', { name: /Clean up a DAW export/ }).click();
  const rec = page.getByRole('region', { name: 'Recipe' });
  const rsteps = rec.getByRole('list', { name: 'Recipe steps' });
  await expect(rsteps.getByRole('listitem')).toHaveCount(5);
  await rec.getByRole('button', { name: 'Move step 1 down' }).click();
  await expect(rec.getByRole('button', { name: 'Move step 2 down' })).toBeFocused();
  await expect(rsteps.getByRole('listitem').first()).toContainText('Fix overlapping notes');
  await rec.getByRole('button', { name: /^Remove step 5/ }).click();
  await rec.getByLabel('Operation to add').selectOption({ label: 'Transpose' });
  await rec.getByRole('button', { name: 'Add step' }).click();
  const edit = rec.getByRole('group', { name: 'Step 5 options' });
  await edit.getByRole('checkbox', { name: 'Semitones' }).check();
  await edit.getByLabel('Condition').selectOption({ label: 'Only channel' });
  await expect(rec.getByRole('region', { name: 'Asked when it runs' })).toBeVisible();
  await rec.getByRole('region', { name: 'Asked when it runs' }).getByRole('spinbutton').fill('7');
  await rec.getByRole('button', { name: 'Run on faulty' }).click();
  const steps = page.getByRole('list', { name: 'Steps' });
  await expect(steps.getByRole('listitem')).toHaveCount(5);
  await expect(steps).toContainText('Transpose');
  await expect(page.getByRole('region', { name: 'Summary' })).toBeVisible();
});
