// Copies Verovio's browser build, unmodified, to public/vendor/verovio (LGPL: kept as a separate, replaceable file).
import { copyFileSync, mkdirSync } from 'node:fs';

const src = new URL('../node_modules/verovio/dist/', import.meta.url);
const dst = new URL('../public/vendor/verovio/', import.meta.url);
mkdirSync(dst, { recursive: true });
for (const f of ['verovio-module.mjs', 'verovio.mjs']) copyFileSync(new URL(f, src), new URL(f, dst));
console.log('Copied Verovio to public/vendor/verovio.');
