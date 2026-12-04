import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';

// electron-vite 5 peers on vite ^5 || ^6 || ^7 (not 8), so vite is pinned to 7.x.
export default defineConfig({
  main: {
    resolve: { alias: { '@shared': resolve('src/shared') } },
    build: {
      rollupOptions: {
        // Brian's stdio MCP server is its own entry: the claude/codex CLIs spawn it with
        // ELECTRON_RUN_AS_NODE=1.
        input: { index: resolve('src/main/index.ts'), 'mcp-server': resolve('src/main/mcp/server.ts') },
      },
    },
  },
  preload: {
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
    plugins: [react()],
  },
});
