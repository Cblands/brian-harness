/**
 * Test switches. The smoke suite drives the built app with `BRIAN_TEST=1` and a set of `BRIAN_*`
 * variables that point it at fakes (another `gh`, another API address, an answer for every dialog).
 * A shipped app must have none of that: a variable that sends real keys to another address is not a
 * test feature there, it is a way in.
 *
 * `__BRIAN_RELEASE__` is replaced with a literal when the app is built (electron.vite.config.ts): true
 * only for `npm run dist`. Every switch is read through this file, and each function tests the literal
 * itself, so in a release build the bundler reduces them to `false` and `undefined` and drops what
 * they guarded. `scripts/check-release.mjs` reads the built files and fails the release if a hook is
 * still in them.
 */

/** True in a test run: a build with test switches in it, started with `BRIAN_TEST=1`. */
export function testing(): boolean {
  return !__BRIAN_RELEASE__ && process.env.BRIAN_TEST === '1';
}

/** A test switch's value: set only in a test run, undefined everywhere else, whatever the environment holds. */
export function testEnv(name: `BRIAN_${string}`): string | undefined {
  return !__BRIAN_RELEASE__ && process.env.BRIAN_TEST === '1' ? process.env[name] || undefined : undefined;
}

/**
 * The address `electron-vite dev` serves the window from. Read only in a build that is not a release:
 * a release loads its own files, whatever this variable says.
 */
export function devRendererUrl(): string | undefined {
  return __BRIAN_RELEASE__ ? undefined : process.env['ELECTRON_RENDERER_URL'] || undefined;
}
