import { existsSync, readdirSync } from 'node:fs';
import { expect, test } from '@playwright/test';

// Every page with an index.html in apps/ is a tool page served at /<tool>/ (vite.config.ts PAGES).
const TOOLS = readdirSync('apps', { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(`apps/${d.name}/index.html`))
  .map((d) => d.name);

for (const path of ['/', ...TOOLS.map((t) => `/${t}/`), '/spike/isolated/']) {
  test(`${path} is cross-origin isolated and loads everything it asks for`, async ({ page }) => {
    const failed: string[] = [];
    page.on('requestfailed', (r) => failed.push(`${r.url()} ${r.failure()?.errorText ?? ''}`));
    page.on('response', (r) => r.status() >= 400 && failed.push(`${r.url()} ${r.status()}`));
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    expect(await page.evaluate(() => self.crossOriginIsolated)).toBe(true);
    expect(failed).toEqual([]);
  });
}

test('the spike plain page stays unisolated for its comparison', async ({ page }) => {
  await page.goto('/spike/');
  expect(await page.evaluate(() => self.crossOriginIsolated)).toBe(false);
});

test('a worker starts under isolation', async ({ page }) => {
  await page.goto('/timing/');
  const echoed = await page.evaluate(async () => {
    const src = URL.createObjectURL(new Blob(['onmessage = (e) => postMessage(e.data)'], { type: 'text/javascript' }));
    const w = new Worker(src);
    return new Promise((resolve) => {
      w.onmessage = (e) => resolve(e.data);
      w.postMessage('ok');
    });
  });
  expect(echoed).toBe('ok');
});
