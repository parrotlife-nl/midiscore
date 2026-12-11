import type { Check } from '../types';

const FILE_NAME = 'miditools-spike-test.txt';

type DirHandle = FileSystemDirectoryHandle & { removeEntry(name: string): Promise<void> };
type Picker = (opts?: { mode?: 'read' | 'readwrite'; id?: string }) => Promise<DirHandle>;

const errorOf = (e: unknown) => ({ name: (e as Error).name, message: (e as Error).message });

export const folder: Check = {
  id: 'folderAccess',
  num: '7',
  title: 'Folder access',
  about: 'Whether the page can open a folder on your computer and write to it, as the Librarian and Toolbox will do with your sound banks and MIDI files.',
  needs: 'click',
  hint: 'Pick any folder you like, for example Downloads, and allow editing when asked. A small test file is written, read back and deleted again.',
  async run(ctx) {
    const w = window as unknown as Record<string, unknown>;
    const storage = navigator.storage as StorageManager | undefined;
    // The picker first: it needs the click's user activation, which awaiting other work can use up.
    const steps: Record<string, unknown> = {};
    const hasPicker = typeof w.showDirectoryPicker === 'function';
    if (hasPicker) {
      ctx.status('Pick a folder in the dialog…');
      try {
        const dir = await (w.showDirectoryPicker as Picker)({ mode: 'readwrite', id: 'miditools-spike' });
        steps.picked = true;
        const fh = await dir.getFileHandle(FILE_NAME, { create: true });
        const text = `Miditools spike ${new Date().toISOString()}`;
        const wr = await fh.createWritable();
        await wr.write(text);
        await wr.close();
        steps.written = true;
        const back = await (await fh.getFile()).text();
        steps.readBackMatches = back === text;
        await dir.removeEntry(FILE_NAME);
        steps.deleted = true;
      } catch (e) {
        steps.error = errorOf(e);
      }
    }
    let estimate: { usageMB: number; quotaMB: number } | null = null;
    try {
      const e = await storage?.estimate();
      if (e) estimate = { usageMB: Math.round((e.usage ?? 0) / 1048576), quotaMB: Math.round((e.quota ?? 0) / 1048576) };
    } catch {
      estimate = null;
    }
    let opfs: boolean | string = typeof storage?.getDirectory === 'function';
    if (opfs) {
      try {
        await storage!.getDirectory();
      } catch (e) {
        opfs = `present but failed: ${(e as Error).name}`;
      }
    }
    const data = {
      showDirectoryPicker: hasPicker,
      showOpenFilePicker: typeof w.showOpenFilePicker === 'function',
      showSaveFilePicker: typeof w.showSaveFilePicker === 'function',
      originPrivateFileSystem: opfs,
      persisted: (await storage?.persisted?.().catch(() => null)) ?? null,
      storageEstimate: estimate,
      folderTest: hasPicker ? steps : 'not available',
    };
    const ok = steps.deleted === true && steps.readBackMatches === true;
    const err = steps.error as { name: string; message: string } | undefined;
    return {
      data,
      rows: [
        { label: 'Folder picker', value: hasPicker ? 'yes' : 'no', explain: 'Without it, files are opened one by one and saved as downloads.' },
        {
          label: 'Write, read back, delete',
          value: !hasPicker ? 'n/a' : ok ? 'all worked' : err ? `failed: ${err.name}` : 'incomplete',
          explain: err ? err.message : 'The full cycle a tool needs to keep a folder of files in sync.',
        },
        { label: 'Open / save file pickers', value: `${data.showOpenFilePicker ? 'yes' : 'no'} / ${data.showSaveFilePicker ? 'yes' : 'no'}`, explain: 'Native open and save dialogs for single files.' },
        { label: 'Private browser storage (OPFS)', value: String(opfs === true ? 'yes' : opfs || 'no'), explain: 'A hidden folder inside the browser, for caches and the shelf.' },
        {
          label: 'Storage quota',
          value: estimate ? `${estimate.usageMB} MB used of ${estimate.quotaMB} MB` : 'n/a',
          explain: 'How much the browser lets this site keep.',
        },
      ],
    };
  },
};
