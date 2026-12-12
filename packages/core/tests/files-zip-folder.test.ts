// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { readFolder, uniqueNames, unzipFiles, writeToFolder, zipFiles, type FolderHandle, type FolderPicker } from '@miditools/core';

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
