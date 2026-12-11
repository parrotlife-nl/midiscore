// Cloudflare Workers static assets: at most 25 MiB per file and 20,000 files (we keep a 5,000 margin).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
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
// Pages at their public URLs (Core spec §2), Verovio as its own files (LGPL, loaded at runtime), and the profiles.
// Every apps/<tool>/index.html must reach /<tool>/, matching the page discovery in vite.config.ts.
const appsDir = new URL('../apps', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const tools = readdirSync(appsDir, { withFileTypes: true })
  .filter((e) => e.isDirectory() && existsSync(join(appsDir, e.name, 'index.html')))
  .map((e) => `${e.name}/index.html`);
// Resolved device profiles under the repository version (Core spec §5.3): the index and the built-in General MIDI.
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const profiles = [`data/profiles/${version}/index.json`, `data/profiles/${version}/gm.json`, `data/profiles/${version}/LICENSE-midi-guide.txt`];
const REQUIRED = ['index.html', '404.html', ...tools, 'vendor/verovio/verovio-module.mjs', 'vendor/verovio/verovio.mjs', ...profiles];
const missing = REQUIRED.filter((f) => !existsSync(join(root, f)));
if (missing.length) {
  console.error(`dist check failed: missing ${missing.join(', ')}`);
  process.exit(1);
}
if (big.length || files > MAX_FILES) {
  console.error(`dist check failed: ${files} files${big.length ? '; too large:\n  ' + big.join('\n  ') : ''}`);
  process.exit(1);
}
console.log(`dist check passed: ${files} files, ${(total / 1048576).toFixed(1)} MiB total.`);
