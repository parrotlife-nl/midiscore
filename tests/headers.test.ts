import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { isolationHeaders } from '../scripts/isolation';

interface Rule {
  pattern: RegExp;
  set: [string, string][];
  detach: string[];
}

/** Parses public/_headers: a path line, then indented `Name: value` or `! Name` lines; # starts a comment. */
function parseHeaders(text: string): Rule[] {
  const rules: Rule[] = [];
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    if (!/^\s/.test(raw)) {
      // Cloudflare's * is a splat: it matches anything, the empty string included.
      const source = raw.trim().replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
      rules.push({ pattern: new RegExp(`^${source}$`), set: [], detach: [] });
      continue;
    }
    const rule = rules.at(-1);
    if (!rule) throw new Error(`header line before any path: ${raw}`);
    const line = raw.trim();
    if (line.startsWith('! ')) rule.detach.push(line.slice(2).trim().toLowerCase());
    else {
      const at = line.indexOf(':');
      rule.set.push([line.slice(0, at).trim().toLowerCase(), line.slice(at + 1).trim()]);
    }
  }
  return rules;
}

/** Applies the rules in file order, as Cloudflare does: matching rules add (joining repeats), `!` removes. */
function resolve(rules: Rule[], path: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const r of rules) {
    if (!r.pattern.test(path)) continue;
    for (const name of r.detach) delete out[name];
    for (const [name, value] of r.set) out[name] = name in out ? `${out[name]}, ${value}` : value;
  }
  return out;
}

const lower = (h: Record<string, string>) => Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), v]));
const RULES = parseHeaders(readFileSync('public/_headers', 'utf8'));
// Every tool page, found as vite.config.ts finds them, so a new tool is covered without editing this list.
const TOOLS = readdirSync('apps').filter((t) => existsSync(`apps/${t}/index.html`));
const PATHS = [
  '/', '/index.html',
  ...TOOLS.flatMap((t) => [`/${t}/`, `/${t}/index.html`]),
  '/spike', '/spike/', '/spike/index.html', '/spike/isolated/', '/spike/isolated/index.html',
  '/assets/score-abc123.js', '/data/profiles/0.2.0/index.json', '/vendor/verovio/verovio.mjs',
];

describe('public/_headers and the dev mirror agree (Core spec §8)', () => {
  test.each(PATHS)('%s', (path) => {
    expect(resolve(RULES, path)).toEqual(lower(isolationHeaders(path)));
  });

  test('the tool pages are found', () => {
    expect(TOOLS).toEqual(expect.arrayContaining(['score', 'timing', 'analyzer', 'toolbox']));
  });

  test('no header value is joined from two rules', () => {
    for (const path of PATHS) for (const v of Object.values(resolve(RULES, path))) expect(v, path).not.toContain(',');
  });

  test('the resolver follows Cloudflare: a detach before the rule it targets does nothing, repeats are joined', () => {
    const rules = parseHeaders('/a\n  ! X-A\n/*\n  X-A: 1\n/a\n  X-A: 2\n');
    expect(resolve(rules, '/a')).toEqual({ 'x-a': '1, 2' });
  });
});
