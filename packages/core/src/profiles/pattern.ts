/**
 * The byte pattern syntax device profiles share (`identity.identity_reply`, storage recipe responses): hex bytes,
 * `xx` for any one byte, `..` for any run of bytes (none included).
 */

type Token = number | 'any' | 'run';

function tokens(pattern: string): Token[] {
  return pattern
    .trim()
    .split(/\s+/)
    .map((t) => {
      if (t === 'xx') return 'any';
      if (t === '..') return 'run';
      if (/^[0-9A-Fa-f]{2}$/.test(t)) return parseInt(t, 16);
      throw new SyntaxError(`Not a byte pattern: ${pattern} ("${t}" is not a hex byte, xx or ..)`);
    });
}

/** Whether `bytes` (one whole message) matches `pattern`. Throws SyntaxError for a malformed pattern. */
export function matchBytePattern(bytes: ArrayLike<number>, pattern: string): boolean {
  const pat = tokens(pattern);
  const b = Array.from(bytes);
  // ok[j]: the pattern so far matches b[0..j). One pass per token keeps a pattern with several runs linear per token.
  let ok = b.map(() => false).concat(false);
  ok[0] = true;
  for (const t of pat) {
    const next = ok.map(() => false);
    for (let j = 0; j <= b.length; j++) {
      if (t === 'run') next[j] = ok[j] || (j > 0 && next[j - 1]);
      else if (j > 0 && ok[j - 1]) next[j] = t === 'any' || b[j - 1] === t;
    }
    ok = next;
  }
  return ok[b.length];
}
