// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { afterEach, vi } from 'vitest';
import { MAX_ZIP_BYTES, MAX_ZIP_ENTRIES, readFolder, uniqueNames, unzipFiles, writeToFolder, zipFiles, type FolderHandle, type FolderPicker } from '@miditools/core';

const text = (b: Uint8Array) => new TextDecoder().decode(b);
// jsdom's Blob has no arrayBuffer()/text(); FileReader works with it.
const blobBytes = (b: Blob) =>
  new Promise<Uint8Array>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(new Uint8Array(r.result as ArrayBuffer));
    r.onerror = () => reject(r.error);
    r.readAsArrayBuffer(b);
  });

describe('uniqueNames', () => {
  it('numbers repeats before the extension, ignoring case, and avoids names already taken', () => {
    expect(uniqueNames(['Beat.mid', 'beat.mid', 'Beat.mid', 'notes', 'notes'])).toEqual(['Beat.mid', 'beat (2).mid', 'Beat (3).mid', 'notes', 'notes (2)']);
    expect(uniqueNames(['a.mid', 'b.mid'], ['A.MID', 'a (2).mid'])).toEqual(['a (3).mid', 'b.mid']);
  });
  it('keeps a leading dot as part of the name', () => {
    expect(uniqueNames(['.hidden', '.hidden'])).toEqual(['.hidden', '.hidden (2)']);
  });
});

describe('zipFiles and unzipFiles', () => {
  it('round-trip bytes and text, with repeated names made unique', async () => {
    const zip = await zipFiles([
      { name: 'a.mid', data: new Uint8Array([0x4d, 0x54, 0x68, 0x64]) },
      { name: 'A.mid', data: new Uint8Array([1, 2, 3]) },
      { name: 'run.mtrun', data: '{"bpm":120,"note":"Ü"}' },
    ]);
    expect(zip.type).toBe('application/zip');
    const back = await unzipFiles(await blobBytes(zip));
    expect(back.map((f) => f.name)).toEqual(['a.mid', 'A (2).mid', 'run.mtrun']);
    expect([...back[0]!.bytes]).toEqual([0x4d, 0x54, 0x68, 0x64]);
    expect(text(back[2]!.bytes)).toBe('{"bpm":120,"note":"Ü"}');
  });
  /** A ZIP written with JSZip directly, so it can hold names zipFiles would never write. */
  const rawZip = async (entries: Record<string, string | Uint8Array>) => {
    const z = new JSZip();
    for (const [name, data] of Object.entries(entries)) z.file(name, data, { createFolders: false });
    return z.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  };

  it.each([
    ['../evil.mid', /climbs out of its folder/],
    ['songs/../../evil.mid', /climbs out of its folder/],
    ['/etc/evil.mid', /starts at the root/],
    ['C:/Windows/evil.mid', /names a drive/],
    ['songs\\evil.mid', /uses a backslash/],
  ])('refuses the unsafe name %s', async (name, why) => {
    await expect(unzipFiles(await rawZip({ 'ok.mid': 'x', [name]: 'x' }))).rejects.toThrow(why);
  });

  it('accepts files in subfolders', async () => {
    const back = await unzipFiles(await rawZip({ 'songs/a.mid': 'a', 'songs/live/b.mid': 'b' }));
    expect(back.map((f) => f.name)).toEqual(['songs/a.mid', 'songs/live/b.mid']);
  });

  it('caps the entries and unpacked bytes, with named defaults', async () => {
    expect([MAX_ZIP_ENTRIES, MAX_ZIP_BYTES]).toEqual([1000, 256 * 1024 * 1024]);
    const three = await rawZip({ 'a': '1', 'b': '2', 'c': '3' });
    await expect(unzipFiles(three, { maxEntries: 2, maxBytes: 1e6 })).rejects.toThrow(/holds 3 files, more than the 2 allowed/);
    // 1 MB of zeros packs to about a kilobyte: the bomb shape.
    const bomb = await rawZip({ 'zeros.bin': new Uint8Array(1024 * 1024) });
    expect(bomb.length).toBeLessThan(10_000);
    await expect(unzipFiles(bomb, { maxEntries: 10, maxBytes: 512 * 1024 })).rejects.toThrow(/unpack to more than/);
    expect((await unzipFiles(bomb, { maxEntries: 10, maxBytes: 2 * 1024 * 1024 }))[0]!.bytes.length).toBe(1024 * 1024);
  });

  it('refuses a file that is not a ZIP with a plain message', async () => {
    await expect(unzipFiles(new Uint8Array([1, 2, 3, 4]))).rejects.toThrow(/not a ZIP file/);
  });
});

/** An in-memory folder behind the File System Access shape. */
function fakeFolder(existing: Record<string, string>, opts: { cancel?: boolean; sub?: string } = {}) {
  const files = new Map(Object.entries(existing));
  const modes: string[] = [];
  const handle: FolderHandle = {
    name: 'Exports',
    async *values() {
      for (const [name, body] of files) yield { kind: 'file' as const, name, getFile: async () => new File([body], name) };
      if (opts.sub) yield { kind: 'directory' as const, name: opts.sub };
    },
    async getFileHandle(name) {
      return {
        async createWritable() {
          const parts: BlobPart[] = [];
          return {
            write: async (d: BlobPart) => void parts.push(d),
            close: async () => void files.set(name, text(await blobBytes(new Blob(parts)))),
          };
        },
      };
    },
  };
  const picker: FolderPicker = async ({ mode }) => {
    modes.push(mode);
    if (opts.cancel) throw new DOMException('The user aborted a request.', 'AbortError');
    return handle;
  };
  return { files, picker, modes };
}

describe('writeToFolder', () => {
  it('writes every file, never over one already there', async () => {
    const f = fakeFolder({ 'beat.mid': 'old' });
    const r = await writeToFolder([{ name: 'Beat.mid', data: 'new' }, { name: 'bass.mid', data: new Uint8Array([65]) }], f.picker);
    expect(r).toEqual({ folder: 'Exports', written: ['Beat (2).mid', 'bass.mid'], renamed: 1 });
    expect(Object.fromEntries(f.files)).toEqual({ 'beat.mid': 'old', 'Beat (2).mid': 'new', 'bass.mid': 'A' });
    expect(f.modes).toEqual(['readwrite']);
  });
  it('returns null when the user cancels, and throws where folders cannot be written', async () => {
    expect(await writeToFolder([{ name: 'a', data: '' }], fakeFolder({}, { cancel: true }).picker)).toBeNull();
    await expect(writeToFolder([{ name: 'a', data: '' }], undefined)).rejects.toThrow(/cannot write into a folder/);
  });
});

describe('readFolder', () => {
  afterEach(() => vi.restoreAllMocks());

  it('without File System Access: a webkitdirectory input, the folder\'s own files only', async () => {
    const file = (path: string, body: string) => {
      const f = new File([body], path.split('/').pop()!);
      Object.defineProperty(f, 'webkitRelativePath', { value: path });
      return f;
    };
    let input: HTMLInputElement | undefined;
    vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (this: HTMLInputElement) {
      input = this;
      Object.defineProperty(this, 'files', { value: [file('Songs/b.mid', 'B'), file('Songs/old/c.mid', 'C'), file('Songs/a.mid', 'A'), file('Songs/notes.txt', 'x')] });
      this.dispatchEvent(new Event('change'));
    });
    const got = await readFolder(/\.mid$/, undefined);
    expect(input?.webkitdirectory).toBe(true);
    expect(got!.map((f) => f.webkitRelativePath)).toEqual(['Songs/a.mid', 'Songs/b.mid']);
  });

  it('without File System Access, a cancelled input gives null', async () => {
    vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (this: HTMLInputElement) {
      this.dispatchEvent(new Event('cancel'));
    });
    expect(await readFolder(undefined, undefined)).toBeNull();
  });

  it('reads the folder\'s own files, filtered and sorted, without subfolders', async () => {
    const f = fakeFolder({ 'b.mid': 'B', 'notes.txt': 'x', 'a.MID': 'A' }, { sub: 'old' });
    const got = await readFolder(/\.midi?$/i, f.picker);
    expect(got!.map((x) => x.name)).toEqual(['a.MID', 'b.mid']);
    expect(text(await blobBytes(got![0]!))).toBe('A');
    expect(f.modes).toEqual(['read']);
  });
  it('returns null when the user cancels', async () => {
    expect(await readFolder(undefined, fakeFolder({}, { cancel: true }).picker)).toBeNull();
  });
});
