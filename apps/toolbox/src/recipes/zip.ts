/**
 * The batch ZIP. Core spec §4.7 gives ZIP to `core` later; this one function is the seam to swap then.
 * JSZip is imported on demand so the page loads without it.
 */
export async function zipFiles(files: { name: string; bytes: Uint8Array }[]): Promise<Blob> {
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  for (const f of files) zip.file(f.name, f.bytes);
  return zip.generateAsync({ type: 'blob', mimeType: 'application/zip', compression: 'DEFLATE' });
}
