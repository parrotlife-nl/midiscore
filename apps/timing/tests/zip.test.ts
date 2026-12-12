import JSZip from 'jszip';
import { expect, test } from 'vitest';
import { uniqueNames, zipFiles } from '../src/zip';

test('names in a ZIP are made unique before the extension', () => {
  expect(uniqueNames(['a.mtrun', 'b.mtrun', 'a.mtrun', 'a.mtrun', 'c'])).toEqual(['a.mtrun', 'b.mtrun', 'a (2).mtrun', 'a (3).mtrun', 'c']);
});

test('the ZIP holds every file with its text', async () => {
  const blob = await zipFiles([{ name: 'one.mtrun', text: '{"a":1}' }, { name: 'two.mtrun', text: '{"b":2}' }]);
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  expect(Object.keys(zip.files).sort()).toEqual(['one.mtrun', 'two.mtrun']);
  expect(await zip.file('two.mtrun')!.async('string')).toBe('{"b":2}');
});
