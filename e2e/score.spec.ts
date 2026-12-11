import { expect, test, type Page } from '@playwright/test';
import { bassline } from '../tests/fixtures/build';

// Verovio draws each page as an <svg class="definition-scale"> inside an outer <svg>; a note head proves real engraving.
async function expectNotation(page: Page) {
  const score = page.locator('#score');
  await expect(score.locator('svg').first()).toBeVisible({ timeout: 30_000 });
  await expect(score.locator('g.note').first()).toBeAttached();
}

test('records the demo sequencer and engraves it', async ({ page }) => {
  await page.goto('/score/');
  // The demo input is always offered, with or without Web MIDI, so no hardware or permission is involved.
  await page.getByLabel('MIDI input').selectOption('demo');
  await page.getByRole('button', { name: 'Record' }).click();
  // The demo sends Start on its own; the live piano roll appears once the take is running.
  await expect(page.locator('#roll')).toBeVisible({ timeout: 10_000 });
  // Two full bars give the transcription enough notes; the position readout (bar:beat) says when they are in.
  await expect(page.getByLabel('Position (bar:beat)')).toHaveText(/^([3-9]|\d{2,}):/, { timeout: 20_000 });
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.locator('#status')).toContainText(/Recorded .*Transcribed [1-9]\d* bars/);
  await expectNotation(page);
});

test('opens a MIDI file and engraves it', async ({ page }) => {
  await page.goto('/score/');
  await page.locator('input[type=file]').setInputFiles({ name: 'bassline.mid', mimeType: 'audio/midi', buffer: Buffer.from(bassline()) });
  await expect(page.locator('#status')).toContainText('Opened bassline.mid');
  await expectNotation(page);
});

test('the shared shelf: put the score on it, open it back, delete the saved project', async ({ page }) => {
  await page.goto('/score/');
  await page.locator('input[type=file]').setInputFiles({ name: 'bassline.mid', mimeType: 'audio/midi', buffer: Buffer.from(bassline()) });
  await expectNotation(page);
  await page.getByRole('button', { name: 'Export' }).click();
  await page.getByRole('button', { name: 'Put on shelf' }).click();
  await expect(page.locator('#status')).toContainText('"bassline" is on the shelf');

  await page.getByRole('button', { name: 'Shelf', exact: true }).click();
  const shelf = page.getByLabel('Shared shelf');
  await expect(shelf.locator('.mt-shelf-row', { hasText: 'bassline' })).toContainText('Score');
  page.once('dialog', (d) => void d.accept());
  await shelf.getByRole('button', { name: 'Open bassline' }).click();
  await expect(page.locator('#status')).toContainText('Opened bassline');
  await expectNotation(page);

  // The auto-saved project shows in Score's storage view once the save is in (the open panel follows each save),
  // and can be deleted there.
  await page.getByRole('button', { name: 'Shelf', exact: true }).click();
  await expect(page.locator('.mt-storage-row[data-ns="score"]')).toBeVisible();
  await page.getByRole('button', { name: 'Delete your Score projects…' }).click();
  await page.getByRole('button', { name: 'Delete your Score projects now' }).click();
  await expect(page.locator('#status')).toContainText('Deleted the saved project');
  await expect(page.locator('.mt-storage-row[data-ns="score"]')).toHaveCount(0);
});
