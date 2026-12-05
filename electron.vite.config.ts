import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';

// `npm run dist` sets BRIAN_RELEASE=1: the test switches and hooks are compiled out of that build
// (src/main/platform/testMode.ts). Every other build, `npm run dev` and the smoke suite's included, has them.
const release = { __BRIAN_RELEASE__: JSON.stringify(process.env.BRIAN_RELEASE === '1') };

// electron-vite 5 peers on vite ^5 || ^6 || ^7 (not 8), so vite is pinned to 7.x.
export default defineConfig({
  main: {
    define: release,
    resolve: { alias: { '@shared': resolve('src/shared') } },
    // The SDKs the main process loads on first use (`await import('openai')`) are loaded with
    // `require`, as its other modules are. The two whose export is a function need the `auto`
    // interop: the default one copies the export's properties and fails on theirs.
    build: {
      rollupOptions: {
        output: { dynamicImportInCjs: false, interop: (id) => (id === 'openai' || id === '@anthropic-ai/sdk' ? 'auto' : 'default') },
      },
    },
  },
  preload: {
    define: release,
    resolve: { alias: { '@shared': resolve('src/shared') } },
  },
  renderer: {
    // Which build this is: the version (bumped by every `npm run dist`) and when it was built.
    define: {
      __APP_VERSION__: JSON.stringify((JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }).version),
      __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
    },
    resolve: {
      alias: {
        '@shared': resolve('src/shared'),
        '@renderer': resolve('src/renderer/src'),
      },
    },
    // electron-vite leaves the page's script unminified unless asked. Minified it is under half the
    // size, which the window parses on every launch. The main and preload bundles stay readable:
    // they are loaded once, and their stack traces are what a bug report quotes.
    build: { minify: 'esbuild' },
    plugins: [react()],
  },
});
