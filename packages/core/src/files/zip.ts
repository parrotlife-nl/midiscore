/**
 * ZIP files (Core spec §4.7) for sharing or downloading several files at once. JSZip (MIT) is loaded on first use,
 * so pages that never zip don't load it.
 */

export interface NamedFile {
  name: string;
  /** Text is written as UTF-8. */
  data: Uint8Array | string;
}

/**
 * Names made unique by " (2)", " (3)" … before the extension, compared without case, since Windows and macOS
 * folders (and the ZIPs opened there) treat "Beat.mid" and "beat.mid" as one file. `taken` holds names already in
 * use, such as the files in a target folder.
 */
export function uniqueNames(names: readonly string[], taken: Iterable<string> = []): string[] {
  const used = new Set([...taken].map((n) => n.toLowerCase()));
  return names.map((n) => {
    const dot = n.lastIndexOf('.');
    const [stem, ext] = dot > 0 ? [n.slice(0, dot), n.slice(dot)] : [n, ''];
    let name = n;
    for (let k = 2; used.has(name.toLowerCase()); k++) name = `${stem} (${k})${ext}`;
    used.add(name.toLowerCase());
    return name;
  });
}

async function jszip() {
  const { default: JSZip } = await import('jszip');
  return JSZip;
}

/** One ZIP of the files, each name made unique (see uniqueNames). */
export async function zipFiles(files: readonly NamedFile[]): Promise<Blob> {
  const JSZip = await jszip();
  const zip = new JSZip();
  const names = uniqueNames(files.map((f) => f.name));
  files.forEach((f, i) => zip.file(names[i]!, f.data));
  return zip.generateAsync({ type: 'blob', mimeType: 'application/zip', compression: 'DEFLATE' });
}

/** The files in a ZIP, in the order stored, folders left out (their files keep the folder path in the name). */
export async function unzipFiles(zipData: Blob | Uint8Array): Promise<{ name: string; bytes: Uint8Array }[]> {
  const JSZip = await jszip();
  let zip;
  try {
    zip = await JSZip.loadAsync(zipData);
  } catch (e) {
    throw new Error(`This is not a ZIP file this page can read (${(e as Error).message}).`);
  }
  const entries = Object.values(zip.files).filter((f) => !f.dir);
  return Promise.all(entries.map(async (f) => ({ name: f.name, bytes: await f.async('uint8array') })));
}
