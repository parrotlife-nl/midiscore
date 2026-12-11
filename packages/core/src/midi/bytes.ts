/** Bytes written as hex text ("F0 7E 7F 06 01 F7"), as fixtures and logs keep them. */

/** Parse hex text (spaces, commas and 0x prefixes allowed) or pass an array through. */
export function parseBytes(bytes: ArrayLike<number> | string): Uint8Array {
  if (typeof bytes !== 'string') return Uint8Array.from(bytes);
  const clean = bytes.replace(/0x/gi, '').replace(/[\s,]+/g, '');
  if (!/^([0-9a-f]{2})*$/i.test(clean)) throw new SyntaxError(`not hex bytes: ${bytes}`);
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(2 * i, 2 * i + 2), 16);
  return out;
}

/** "F0 7E 7F 06 01 F7". */
export function formatBytes(bytes: ArrayLike<number>): string {
  return Array.from(bytes, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
}
