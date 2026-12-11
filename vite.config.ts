import { fileURLToPath } from 'node:url';
import type { Connect, Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

const page = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// Production gets these headers from public/_headers; this mirrors them for dev and preview.
const isolateSpike: Connect.NextHandleFunction = (req, res, next) => {
  if (req.url?.startsWith('/spike/isolated')) {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  }
  next();
};

const spikeIsolation: Plugin = {
  name: 'spike-isolation',
  configureServer(server) {
    server.middlewares.use(isolateSpike);
  },
  configurePreviewServer(server) {
    server.middlewares.use(isolateSpike);
  },
};

export default defineConfig({
  base: './',
  resolve: {
    alias: {
      '@miditools/core': fileURLToPath(new URL('./packages/core/src/index.ts', import.meta.url)),
    },
  },
  plugins: [spikeIsolation],
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1500,
    rolldownOptions: {
      input: {
        main: page('./index.html'),
        spike: page('./spike/index.html'),
        spikeIsolated: page('./spike/isolated/index.html'),
      },
    },
  },
  test: {
    include: ['tests/**/*.test.ts', 'packages/**/*.test.ts'],
    environment: 'node',
    testTimeout: 30000,
  },
});
