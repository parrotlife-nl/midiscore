import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const design = readFileSync(new URL('../../../DESIGN.md', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/tokens.css', import.meta.url), 'utf8');
const cssValue = (name: string) => css.match(new RegExp(`${name}:\\s*([^;]+);`))?.[1].trim();

describe('tokens.css mirrors DESIGN.md', () => {
  // Rows of the colour table: | `--name` | `#value` | use |
  const rows = [...design.matchAll(/^\| `(--[a-z0-9-]+)` \| `(#[0-9a-fA-F]{3,8})` \|/gm)].map((m) => [m[1], m[2]] as const);

  it('finds the colour table', () => {
    expect(rows.map(([n]) => n)).toEqual(expect.arrayContaining(['--accent', '--data', '--focus']));
  });

  it.each(rows)('%s is %s', (name, value) => {
    expect(cssValue(name)?.toLowerCase()).toBe(value.toLowerCase());
  });

  it('every size DESIGN.md names as a token is defined', () => {
    for (const m of design.matchAll(/(\d+) \(`(--fs-[a-z-]+)`/g)) expect(cssValue(m[2]!)).toBe(`${m[1]}px`);
    expect(cssValue('--fs-readout')).toBe('44px');
  });
});
