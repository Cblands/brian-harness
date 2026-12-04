import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

// Tests run under Electron's Node (ELECTRON_RUN_AS_NODE, see package.json) because
// better-sqlite3 is rebuilt against Electron's ABI.
export default defineConfig({
  resolve: { alias: { '@shared': resolve(__dirname, 'src/shared') } },
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    pool: 'forks',
  },
});
