// Topic worktrees live in .worktrees/ inside the repository. Each is a whole checkout, so a tool that scans or
// watches it would test, typecheck, bundle or lint another branch's files. This puts probe files there and fails if
// any tool's file discovery picks them up.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import picomatch from 'picomatch';
import { globSync } from 'tinyglobby';
import { loadConfigFromFile } from 'vite';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// Reserved name: the check deletes this folder before and after it runs, so never name a worktree __probe__.
const probe = join(root, '.worktrees', '__probe__');
const inProbe = (p) => resolve(root, p).startsWith(probe);
const PROBE_FILES = {
  'tests/probe.test.ts': "import { test } from 'vitest'; test('probe', () => { throw new Error('.worktrees was scanned'); });\n",
  'apps/probe/index.html': '<!doctype html><script type="module" src="./main.ts"></script>\n',
  'apps/probe/main.ts': 'navigator.requestMIDIAccess();\nconst broken: number = "type error";\nexport {};\n',
  'site/probe.html': '<!doctype html>\n',
  'e2e/probe.spec.ts': "import { test } from '@playwright/test'; test('probe', () => { throw new Error('.worktrees was scanned'); });\n",
};

const problems = [];
const check = (what, files) => {
  const hits = files.filter(inProbe).map((f) => relative(root, resolve(root, f)));
  if (hits.length) problems.push(`${what} picks up ${hits.join(', ')}`);
};

rmSync(probe, { recursive: true, force: true });
for (const [path, text] of Object.entries(PROBE_FILES)) {
  mkdirSync(dirname(join(probe, path)), { recursive: true });
  writeFileSync(join(probe, path), text);
}
try {
  // Vite and Vitest: the same config file.
  for (const command of ['serve', 'build']) {
    const { config } = await loadConfigFromFile({ command, mode: 'production' }, join(root, 'vite.config.ts'), root, 'silent');
    const test = config.test ?? {};
    check(`vitest (${command})`, globSync(test.include ?? [], { cwd: root, ignore: test.exclude ?? [], dot: true, absolute: true }));
    const ignored = [config.server?.watch?.ignored ?? []].flat();
    const watched = picomatch(ignored.filter((p) => typeof p === 'string'), { dot: true });
    for (const f of Object.keys(PROBE_FILES)) {
      const abs = join(probe, f).replace(/\\/g, '/');
      if (!watched(abs)) problems.push(`the dev server watches ${relative(root, abs)} (server.watch.ignored)`);
    }
    const entries = config.optimizeDeps?.entries ?? ['**/*.html'];
    check(`optimizeDeps.entries (${command})`, globSync([entries].flat(), { cwd: root, ignore: ['**/node_modules/**'], dot: true, absolute: true }));
    check(`build inputs (${command})`, Object.values(config.build?.rolldownOptions?.input ?? {}));
  }

  // TypeScript: both projects.
  for (const project of ['tsconfig.json', 'e2e/tsconfig.json']) {
    const listed = execFileSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '--listFilesOnly', '-p', project], { cwd: root, encoding: 'utf8' });
    check(`tsc -p ${project}`, listed.split(/\r?\n/).filter(Boolean));
  }

  // Playwright.
  const { config: pw } = await loadConfigFromFile({ command: 'build', mode: 'production' }, join(root, 'playwright.config.ts'), root, 'silent');
  check('playwright', globSync(['**/*.spec.ts', '**/*.test.ts'], { cwd: resolve(root, pw.testDir ?? '.'), ignore: ['**/node_modules/**'], dot: true, absolute: true }));

  // The architecture test's own file discovery: the probe names Web MIDI in an app, which it must not see.
  try {
    execFileSync(process.execPath, [join(root, 'node_modules/vitest/vitest.mjs'), 'run', 'tests/architecture.test.ts'], { cwd: root, stdio: 'pipe' });
  } catch (err) {
    const out = `${err.stdout ?? ''}${err.stderr ?? ''}`;
    // Its other failures are reported by `npm test`; here only the probe counts.
    if (out.includes('__probe__')) problems.push('tests/architecture.test.ts scans .worktrees');
  }
} finally {
  rmSync(probe, { recursive: true, force: true });
}

if (problems.length) {
  console.error(`.worktrees check failed:\n- ${problems.join('\n- ')}`);
  process.exit(1);
}
console.log('.worktrees check passed: no tool scans or watches .worktrees/.');
