// Fails when a production dependency (anything shipped to the browser) has a licence
// outside the allow-list. LGPL is allowed for Verovio only: it is served as a separate,
// unmodified file so users can replace it (see THIRD_PARTY_NOTICES.md).
import { readFileSync } from 'node:fs';

const ALLOWED = new Set(['MIT', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', '0BSD', 'Unlicense', 'MPL-2.0', 'CC0-1.0', 'Zlib']);
const LGPL_OK = new Set(['verovio']);

const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
const problems = [];
let count = 0;
for (const [path, info] of Object.entries(lock.packages ?? {})) {
  if (!path || info.dev || info.devOptional) continue;
  const name = path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);
  let license = info.license;
  if (!license) {
    try {
      license = JSON.parse(readFileSync(new URL(`../${path}/package.json`, import.meta.url), 'utf8')).license;
    } catch {
      /* not installed (optional for another platform) */
    }
  }
  count++;
  // SPDX expression: any OR-alternative whose AND-terms are all allowed.
  const alts = String(license ?? 'UNKNOWN').replace(/[()]/g, '').split(/\s+OR\s+/i);
  const okId = (id) => ALLOWED.has(id) || (id.startsWith('LGPL') && LGPL_OK.has(name));
  const ok = alts.some((alt) => alt.split(/\s+AND\s+/i).every((id) => okId(id.trim())));
  if (!ok) problems.push(`${name}: ${license ?? 'no licence field'}`);
}
if (problems.length) {
  console.error('Licence check failed:\n  ' + problems.join('\n  '));
  process.exit(1);
}
console.log(`Licence check passed for ${count} production packages.`);
