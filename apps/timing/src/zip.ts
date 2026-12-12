/**
 * One ZIP of several files, for sharing many runs where .mtrun attachments are refused (GitHub). Core spec §4.7
 * gives ZIP to core later; this is the seam to swap then. JSZip is loaded on demand so the page loads without it.
 */
export async function zipFiles(files: { name: string; text: string }[]): Promise<Blob> {
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  for (const f of files) zip.file(f.name, f.text);
  return zip.generateAsync({ type: 'blob', mimeType: 'application/zip', compression: 'DEFLATE' });
}

/** Names made unique by a " (2)", " (3)" … before the extension. */
export function uniqueNames(names: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return names.map((n) => {
    const k = (seen.get(n) ?? 0) + 1;
    seen.set(n, k);
    if (k === 1) return n;
    const dot = n.lastIndexOf('.');
    return dot > 0 ? `${n.slice(0, dot)} (${k})${n.slice(dot)}` : `${n} (${k})`;
  });
}
