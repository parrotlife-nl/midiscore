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
