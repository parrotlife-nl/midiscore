import { expect, test, type Page } from '@playwright/test';
import { smf, type N } from '../tests/fixtures/build';

/** 8 bars at 100 BPM in C major: I–vi–IV–V as held chords, a root bass on every beat, a hi-hat on 8ths. */
function progression(): Uint8Array {
  const n: N[] = [];
  const chords = [
    [60, 64, 67],
    [57, 60, 64],
    [53, 57, 60],
    [55, 59, 62],
  ];
  for (let bar = 0; bar < 8; bar++) {
    const b = bar * 1920;
    const c = chords[bar % 4];
    for (const p of c) n.push({ ch: 1, p, on: b, len: 1800, v: 80 });
    for (let beat = 0; beat < 4; beat++) n.push({ ch: 0, p: c[0] - 24, on: b + beat * 480, len: 400, v: 96 });
    for (let i = 0; i < 8; i++) n.push({ ch: 9, p: 42, on: b + i * 240, len: 60, v: i % 2 ? 70 : 100 });
  }
  return smf(n, { bpm: 100 });
}

const readout = (page: Page, card: string) => page.locator(`#card-${card} .big`);

test('the demo input shows tempo from clock, a key and chords', async ({ page }) => {
  await page.goto('/analyzer/');
  await expect(page).toHaveTitle('Analyzer · Miditools');
  // The demo input is always offered, with or without Web MIDI, so no hardware or permission is involved.
  await page.locator('summary', { hasText: 'Inputs' }).click();
  await page.getByLabel('Demo sequencer (simulated)').check();
  await page.getByRole('button', { name: 'Record' }).click();
  await expect(readout(page, 'tempo')).toHaveText(/^11[12]\.\d BPM$/, { timeout: 15_000 });
  await expect(page.locator('#card-tempo')).toContainText('from MIDI clock');
  await expect(page.locator('.clock')).toHaveText(/Clock · Demo/);
  await expect(page.getByLabel('Position (bar:beat)')).toHaveText(/^([2-9]|\d{2,}):[1-4]$/, { timeout: 15_000 });
  await expect(readout(page, 'key')).not.toHaveText('–', { timeout: 15_000 });
  await expect(readout(page, 'chord')).not.toHaveText('–', { timeout: 15_000 });
  // M drops a marker at the current bar.
  await page.keyboard.press('m');
  await expect(page.getByRole('button', { name: 'Drop marker' })).toHaveText('Marker · 1');
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.locator('#status')).toContainText('Stopped.');
  await expect(readout(page, 'tempo')).toHaveText(/^11[12]\.\d BPM$/);
});

test('opens a MIDI file, shows the whole-file result, and plays it through the analysis', async ({ page }) => {
  await page.goto('/analyzer/');
  await page.locator('input[type=file]').setInputFiles({ name: 'progression.mid', mimeType: 'audio/midi', buffer: Buffer.from(progression()) });
  await expect(page.locator('#status')).toContainText('Opened progression.mid');
  // Instant whole-session result, no playback needed.
  await expect(readout(page, 'tempo')).toHaveText(/^(99\.\d|100\.\d) BPM$/);
  await expect(readout(page, 'key')).toHaveText(/C major|A minor|C ionian/);
  await expect(readout(page, 'chord')).not.toHaveText('–');
  // Play replays it at playback speed through the same engine; the position advances.
  await page.getByRole('button', { name: 'Play' }).click();
  await expect(page.getByLabel('Position (bar:beat)')).toHaveText(/^([2-9]|\d{2,}):[1-4]$/, { timeout: 15_000 });
  await page.keyboard.press(' ');
  await expect(page.locator('#status')).toContainText('Stopped.');
});
