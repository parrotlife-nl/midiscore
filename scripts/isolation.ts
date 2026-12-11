/**
 * The cross-origin isolation headers the dev and preview servers send, mirroring public/_headers (which only
 * Cloudflare reads). tests/headers.test.ts resolves public/_headers the way Cloudflare does and checks that both
 * agree on every kind of path, so the two cannot drift.
 */
// /spike without a slash only redirects to /spike/ (Cloudflare and dev alike), so it never serves the page.
const PLAIN_SPIKE = new Set(['/spike/', '/spike/index.html']);

export const ISOLATION = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' } as const;

/** Headers for a request path (query string allowed): every path but the spike's plain comparison page is isolated. */
export function isolationHeaders(url: string): Record<string, string> {
  return PLAIN_SPIKE.has(url.split('?')[0]) ? {} : { ...ISOLATION };
}
