// Cloudflare Workers static assets: at most 25 MiB per file and 20,000 files (we keep a 5,000 margin).
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const MAX_FILE = 25 * 1024 * 1024;
const MAX_FILES = 5000;
const root = new URL('../dist', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
let files = 0;
let total = 0;
const big = [];
(function walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else {
      const s = statSync(p).size;
      files++;
      total += s;
      if (s > MAX_FILE) big.push(`${p} (${(s / 1048576).toFixed(1)} MiB)`);
    }
  }
})(root);
if (big.length || files > MAX_FILES) {
  console.error(`dist check failed: ${files} files${big.length ? '; too large:\n  ' + big.join('\n  ') : ''}`);
  process.exit(1);
}
console.log(`dist check passed: ${files} files, ${(total / 1048576).toFixed(1)} MiB total.`);
