import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Connect, Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

/**
 * Pages live in their own folders (site/, apps/<tool>/) but are served at the URLs of Core spec §2. Source HTML
 * path → public path; the build moves the emitted HTML there and the dev server rewrites requests to the source.
 */
const PAGES: Record<string, string> = {
  'site/index.html': 'index.html',
  'site/404.html': '404.html',
  'apps/score/index.html': 'score/index.html',
};
/** Entry (and chunk) name per page: the public folder, 'site' for the root. */
const entryName = (url: string) => url.replace(/\/?index\.html$|\.html$/, '') || 'site';

// Dev only: public path → source HTML, plus /score → /score/ like Cloudflare's trailing-slash handling.
const routes = new Map<string, string>();
for (const [src, url] of Object.entries(PAGES)) {
  routes.set('/' + url, '/' + src);
  if (url.endsWith('index.html')) routes.set('/' + url.slice(0, -'index.html'.length), '/' + src);
}

const rewrite: Connect.NextHandleFunction = (req, res, next) => {
  const [path, query] = (req.url ?? '/').split('?');
  const q = query ? '?' + query : '';
  if (!path.endsWith('/') && routes.has(path + '/')) {
    res.statusCode = 301;
    res.setHeader('Location', path + '/' + q);
    res.end();
    return;
  }
  const src = routes.get(path);
  if (src) req.url = src + q;
  next();
};

const pages: Plugin = {
  name: 'miditools-pages',
  configureServer(server) {
    server.middlewares.use(rewrite);
  },
  writeBundle(options) {
    const out = options.dir ?? here('./dist');
    for (const [src, url] of Object.entries(PAGES)) {
      const from = `${out}/${src}`;
      if (!existsSync(from)) continue;
      mkdirSync(dirname(`${out}/${url}`), { recursive: true });
      renameSync(from, `${out}/${url}`);
    }
    for (const dir of new Set(Object.keys(PAGES).map((s) => s.split('/')[0]))) rmSync(`${out}/${dir}`, { recursive: true, force: true });
  },
};

const alias = (name: string) => ({ find: new RegExp(`^@miditools/${name}$`), replacement: here(`./packages/${name}/src/index.ts`) });

export default defineConfig({
  // Absolute base: pages sit at different depths (/ and /score/) and share one assets folder.
  base: '/',
  appType: 'mpa',
  plugins: [pages],
  resolve: { alias: [alias('core'), alias('notation'), alias('ui')] },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1500,
    rolldownOptions: {
      input: Object.fromEntries(Object.entries(PAGES).map(([src, url]) => [entryName(url), here(`./${src}`)])),
    },
  },
  test: {
    include: ['tests/**/*.test.ts', 'packages/*/tests/**/*.test.ts', 'apps/*/tests/**/*.test.ts'],
    environment: 'node',
    testTimeout: 30000,
  },
});
