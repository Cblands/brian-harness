import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

// Tests run under Electron's Node (ELECTRON_RUN_AS_NODE, see package.json) because
// better-sqlite3 is rebuilt against Electron's ABI.
export default defineConfig({
  // Unit tests exercise the test switches, so they run as a build that has them (see src/main/platform/testMode.ts).
  define: { __BRIAN_RELEASE__: 'false' },
  resolve: { alias: { '@shared': resolve(__dirname, 'src/shared') } },
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    pool: 'forks',
    // Several tests start real programs (git, the macOS sandbox). On a busy CI runner the first git
    // call alone has taken more than the default 5 seconds; a test that hangs still fails.
    testTimeout: 20_000,
  },
});
