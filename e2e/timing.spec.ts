import { expect, test } from '@playwright/test';

test('the start page links to Timing', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Timing' }).click();
  await expect(page).toHaveURL(/\/timing\/$/);
  await expect(page).toHaveTitle('Timing · Miditools');
  // Timing links back to the start page.
  await page.locator('#status').getByRole('link', { name: 'Miditools' }).click();
  await expect(page).toHaveURL(/\/$/);
});

// Simulated ports need no Web MIDI permission; ?simspeed runs them faster than real time.
test('self-test and clock stability on simulated ports', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/timing/?simspeed=20');
  await expect(page.locator('#precision')).toContainText('±');

  // Self-test through the simulated loopback.
  await expect(page.getByRole('button', { name: /Self-test/ })).toHaveAttribute('aria-current', 'true');
  await page.getByLabel('Input', { exact: true }).selectOption({ label: 'Simulated loopback' });
  await page.getByLabel('Output', { exact: true }).selectOption({ label: 'Simulated loopback' });
  await expect(page.locator('.wiring-list')).toContainText('Timing out (Simulated loopback)');
  await page.getByRole('button', { name: 'Start' }).click();
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  const card = page.getByRole('region', { name: 'Report card' });
  await expect(card.locator('.verdict-word')).toContainText('±', { timeout: 45_000 });
  await expect(card).toContainText('Input precision');
  // The self-test result replaces the load-time floor, and the test list shows it.
  await expect(page.locator('#precision')).toContainText('in ±');
  await expect(page.getByRole('button', { name: /Self-test/ })).toContainText('±');

  // Clock stability from the simulated master, started with Space.
  await page.getByRole('button', { name: /Clock stability/ }).click();
  await page.getByLabel('Input', { exact: true }).selectOption({ label: 'Simulated clock (master)' });
  await page.getByLabel('Length').selectOption('quick');
  await page.locator('#panel h2').click();
  await page.keyboard.press('Space');
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  await expect(card.locator('.verdict-word')).toHaveText(/Tight|Acceptable|Loose|Short|or /, { timeout: 45_000 });
  await expect(card).toContainText('Phase jitter P99');
  await expect(page.getByRole('button', { name: /Clock stability/ })).toContainText(/Tight|Acceptable|Loose|Short|Can’t tell/);

  // The chart has a table alternative behind Details.
  await card.getByText('Details').click();
  await expect(card.locator('table.data').first()).toBeVisible();

  // Runs are kept per setup: after a reload the last verdict is still there.
  await page.reload();
  await expect(page.getByRole('button', { name: /Clock stability/ })).toContainText(/Tight|Acceptable|Loose|Short|Can’t tell/);
  expect(errors).toEqual([]);
});

test('a run with the tab hidden is marked invalid', async ({ page }) => {
  await page.goto('/timing/?simspeed=20');
  await page.getByRole('button', { name: /Clock stability/ }).click();
  await page.getByLabel('Input', { exact: true }).selectOption({ label: 'Simulated clock (master)' });
  await page.getByLabel('Length').selectOption('quick');
  await page.getByRole('button', { name: 'Start' }).click();
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.locator('#panel')).toContainText('The tab was hidden during this run');
  await page.getByRole('button', { name: 'Stop' }).click();
  const card = page.getByRole('region', { name: 'Report card' });
  await expect(card).toContainText('The tab was hidden during this run');
  await expect(card).toContainText('Stopped early');
  await expect(page.getByRole('button', { name: /Clock stability/ })).toContainText('(invalid)');
});
