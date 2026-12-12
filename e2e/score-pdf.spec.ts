import { expect, test, type Page } from '@playwright/test';
import { inflateSync } from 'node:zlib';
import { smf } from '../tests/fixtures/build';

// Proposal §11: the PDF prints correctly on A4 and Letter. 32 bars of 4 staves give more than one page, so page
// numbers are checked too.
const long = () =>
  smf(
    [0, 1, 2, 3].flatMap((ch) => Array.from({ length: 32 * 4 }, (_, i) => ({ ch, p: 48 + ch * 7 + (i % 5), on: i * 480, len: 450 }))),
    { names: { 0: 'Bass', 1: 'Cello', 2: 'Viola', 3: 'Violin' } },
  );

/** The PDF's raw bytes as Latin-1 text, its pages' MediaBoxes in points, and its content streams inflated. */
function readPdf(bytes: Buffer) {
  const text = bytes.toString('latin1');
  const boxes = [...text.matchAll(/\/Type \/Page\b[^]*?\/MediaBox \[([\d.\s]+)\]/g)].map((m) => m[1].trim().split(/\s+/).map(Number));
  const streams: string[] = [];
  for (const m of text.matchAll(/stream\r?\n/g)) {
    const start = m.index! + m[0].length;
    const end = text.indexOf('endstream', start);
    try {
      streams.push(inflateSync(bytes.subarray(start, end)).toString('latin1'));
    } catch {
      /* not a Flate stream */
    }
  }
  return { text, boxes, content: streams.join('\n') };
}

async function savePdf(page: Page, size: 'A4' | 'Letter') {
  await page.locator('#inspector select').first().selectOption(size);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save PDF' }).click()]);
  await expect(page.locator('#status')).toContainText(new RegExp(`PDF saved \\((\\d+) pages, ${size}\\)`));
  expect(dl.suggestedFilename()).toBe('Quartet.pdf');
  return readPdf(Buffer.concat(await (await dl.createReadStream()).toArray()));
}

test('the PDF has A4 and Letter pages, the title and page numbers', async ({ page }) => {
  await page.goto('/score/');
  await page.locator('input[type=file]').setInputFiles({ name: 'Quartet.mid', mimeType: 'audio/midi', buffer: Buffer.from(long()) });
  await expect(page.locator('#score g.note').first()).toBeAttached({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Export' }).click();

  // 1 mm = 72 / 25.4 pt: A4 210 × 297 mm, Letter 8.5 × 11 in.
  const sizes = { A4: [595.28, 841.89], Letter: [612, 792] } as const;
  for (const size of ['A4', 'Letter'] as const) {
    const pdf = await savePdf(page, size);
    expect(pdf.text.startsWith('%PDF-')).toBe(true);
    expect(pdf.boxes.length).toBeGreaterThan(1);
    for (const [x, y, w, h] of pdf.boxes) {
      expect([x, y]).toEqual([0, 0]);
      expect(w).toBeCloseTo(sizes[size][0], 0);
      expect(h).toBeCloseTo(sizes[size][1], 0);
    }
    expect(pdf.text).toContain('/Title (Quartet)');
    // The header carries the title.
    expect(pdf.content).toContain('(Quartet) Tj');
    // Each page's number, in 10 pt text centred 8 mm above the bottom edge (bar numbers are text too, so the size
    // and place are what tell a page number apart).
    const numbers = [...pdf.content.matchAll(/ 10 Tf\n[^\n]*\n[^\n]*\n([\d.]+) ([\d.]+) Td\n\((\d+)\) Tj/g)];
    expect(numbers.map((m) => Number(m[3]))).toEqual(pdf.boxes.map((_, i) => i + 1));
    for (const [, x, y] of numbers) {
      expect(Math.abs(Number(x) - sizes[size][0] / 2)).toBeLessThan(10);
      expect(Number(y)).toBeCloseTo((8 * 72) / 25.4, 0);
    }
    // The notation is vector drawing, not an empty page: many path operations per page.
    expect((pdf.content.match(/ c\n| l\n| re\n/g) ?? []).length).toBeGreaterThan(200 * pdf.boxes.length);
  }
});
