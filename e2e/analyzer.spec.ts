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
  await expect(readout(page, 'key')).toHaveText(/C major/);
  await expect(readout(page, 'chord')).not.toHaveText('–');
  // Play replays it at playback speed through the same engine; the position advances.
  await page.getByRole('button', { name: 'Play' }).click();
  await expect(page.getByLabel('Position (bar:beat)')).toHaveText(/^([2-9]|\d{2,}):[1-4]$/, { timeout: 15_000 });
  await page.keyboard.press(' ');
  await expect(page.locator('#status')).toContainText('Stopped.');
});

const card = (page: Page, id: string) => page.locator(`#card-${id}`);
const place = (page: Page, id: string) =>
  card(page, id).evaluate((el) => [el.dataset.x, el.dataset.y, el.dataset.w, el.dataset.h].map(Number));

test.describe('dashboard', () => {
  test('remove a card and add it back from the library', async ({ page }) => {
    await page.goto('/analyzer/');
    const library = page.getByRole('complementary', { name: 'Card library' });
    await expect(library.getByText('Every card is on the dashboard')).toBeVisible();
    await page.getByRole('button', { name: 'Remove Which notes?' }).click();
    await expect(card(page, 'notes')).toHaveCount(0);
    await expect(page.locator('#dash-live')).toHaveText(/Which notes\? removed/);
    const add = library.getByRole('button', { name: 'Add Which notes?' });
    await expect(add).toBeVisible();
    await add.click();
    await expect(card(page, 'notes')).toBeVisible();
    await expect(card(page, 'notes')).toBeFocused();
    await expect(add).toHaveCount(0);
  });

  test('drag a card in from the library onto the grid', async ({ page }) => {
    await page.goto('/analyzer/');
    await page.getByRole('button', { name: 'Remove Tempo' }).click();
    const item = page.getByRole('button', { name: 'Add Tempo' });
    const target = await card(page, 'key').boundingBox();
    await item.hover();
    await page.mouse.down();
    await page.mouse.move(target!.x + 10, target!.y + 10, { steps: 8 });
    await page.mouse.up();
    await expect(card(page, 'tempo')).toBeVisible();
    expect((await place(page, 'tempo')).slice(0, 2)).toEqual([4, 0]);
  });

  test('move and resize a card with the keyboard; the layout is kept after a reload', async ({ page }) => {
    await page.goto('/analyzer/');
    await card(page, 'tempo').focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#dash-live')).toHaveText('Tempo moved to column 2, row 1.');
    await page.keyboard.press('Shift+ArrowLeft');
    await expect(page.locator('#dash-live')).toHaveText('Tempo resized to 3 columns by 4 rows.');
    expect(await place(page, 'tempo')).toEqual([1, 0, 3, 4]);
    await expect(card(page, 'tempo')).toBeFocused();
    // The shared keys still work while a card has focus: R asks for an input, and the card stays put.
    await page.keyboard.press('r');
    await expect(page.locator('#status')).toContainText('Pick an input first');
    expect(await place(page, 'tempo')).toEqual([1, 0, 3, 4]);
    await card(page, 'chord').getByRole('button', { name: 'Numerals' }).click();
    await page.getByRole('button', { name: 'Remove Which notes?' }).click();
    // Reload once every change is written, as a user's next visit would find it.
    await expect(page.locator('html')).toHaveAttribute('data-dashboard-saved', 'yes');
    await page.reload();
    await expect(card(page, 'tempo')).toBeVisible();
    expect(await place(page, 'tempo')).toEqual([1, 0, 3, 4]);
    await expect(card(page, 'notes')).toHaveCount(0);
    await expect(card(page, 'chord').getByRole('button', { name: 'Numerals' })).toHaveAttribute('aria-pressed', 'true');
  });

  test('Settings shows the stored dashboard; deleting it brings back the default layout', async ({ page }) => {
    await page.goto('/analyzer/');
    await page.getByRole('button', { name: 'Remove Which notes?' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-dashboard-saved', 'yes');
    const open = page.getByRole('button', { name: 'Settings' });
    await open.click();
    const stored = page.getByRole('region', { name: 'Stored data' });
    await expect(stored.getByRole('heading', { name: 'Saved in this browser' })).toBeVisible();
    const row = stored.locator('.mt-storage-row[data-ns="analyzer"]');
    await expect(row).toContainText('Analyzer');
    await row.getByRole('button', { name: 'Delete…' }).click();
    await stored.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(card(page, 'notes')).toBeVisible();
    await expect(row.getByRole('button', { name: 'Delete…' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('region', { name: 'Settings' })).toBeHidden();
    await expect(open).toBeFocused();
    await page.reload();
    await expect(card(page, 'notes')).toBeVisible();
  });

  test('pick the Harmony layout, save it under a name and open it again', async ({ page }) => {
    await page.goto('/analyzer/');
    await page.getByRole('button', { name: 'Harmony' }).click();
    await expect(page.locator('#dashboard .card')).toHaveCount(3);
    for (const id of ['key', 'chord', 'notes']) await expect(card(page, id)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add Tempo' })).toBeVisible();
    await page.getByLabel('Layout name').fill('Keys only');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('button', { name: 'Reset ★' }).click();
    await expect(page.locator('#dashboard .card')).toHaveCount(7);
    await page.getByLabel('Saved layouts').selectOption('Keys only');
    await page.getByRole('button', { name: 'Open', exact: true }).click();
    await expect(page.locator('#dashboard .card')).toHaveCount(3);
  });

  test('drag a header to move and the corner to resize', async ({ page }) => {
    await page.goto('/analyzer/');
    const head = card(page, 'tempo').locator('h2');
    const tempo = await card(page, 'tempo').boundingBox();
    const key = await card(page, 'key').boundingBox();
    const hb = await head.boundingBox();
    // Grab the header beside the title and drag it one card width to the right.
    const [x, y] = [hb!.x + hb!.width + 6, hb!.y + hb!.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + key!.x - tempo!.x, y, { steps: 10 });
    await page.mouse.up();
    expect((await place(page, 'tempo')).slice(0, 2)).toEqual([4, 0]);
    const grip = await card(page, 'tempo').locator('.card-resize').boundingBox();
    await page.mouse.move(grip!.x + 8, grip!.y + 8);
    await page.mouse.down();
    await page.mouse.move(grip!.x + 8 - 200, grip!.y + 8, { steps: 10 });
    await page.mouse.up();
    expect((await place(page, 'tempo'))[2]).toBe(3);
  });
});
