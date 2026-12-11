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
