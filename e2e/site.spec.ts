import { expect, test } from '@playwright/test';

test('the start page links to Score', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveTitle('Miditools');
  await page.getByRole('link', { name: 'Score' }).click();
  await expect(page).toHaveURL(/\/score\/$/);
  await expect(page).toHaveTitle('Score · Miditools');
  // Score links back to the start page from its status line.
  await page.locator('#status').getByRole('link', { name: 'Miditools' }).click();
  await expect(page).toHaveURL(/\/$/);
});
