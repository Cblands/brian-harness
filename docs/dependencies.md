# Dependencies

How to fix a vulnerable or outdated dependency without breaking the build. A Dependabot alert or an
`npm audit` finding is usually in a package another package brings in, and the usual fix, forcing a
newer version with an npm override, can break a tool that only runs while building or packaging.
No unit test covers that code, and local caches can skip it, so a green local run proves nothing
unless the changed code actually ran. This page says what to check and keeps the list of overrides.

## What ships and what does not

Only the `dependencies` of `package.json` and what they bring in ship in the app. CI's
`npm audit --omit=dev --audit-level=high` fails on a known high vulnerability in that tree. The
`devDependencies` (Electron, electron-builder, `@electron/rebuild`, the test and lint tools) run on
the developer's machine and in CI, never in the app. A vulnerability there still matters, because it
runs on those machines, but it is a build-tool risk, not an app risk.

`npm ls <package>` shows who brings a package in. `npm ls <package> --omit=dev` shows whether it
ships.

## Fixing an alert

Use the first of these that works:

1. **Refresh the lockfile** when the parent's range already allows the fixed version:
   `npm update <package>`. This needs no override.
2. **Upgrade the direct dependency** to a release that takes the fix.
3. **Override the parent** to a release that takes the fix, scoped to the package that asks for the
   old one (`"@electron/rebuild": { "node-gyp": "^13.2.0" }`). This keeps the parent and the
   vulnerable package at versions that were released, and tested, together.
4. **Override the vulnerable package itself**, last. Scope the key to the vulnerable versions
   (`"minimatch@>=7.0.0 <11.0.8"`) so copies of other major versions, which may have another API,
   are left alone.

For steps 3 and 4, and for any major-version upgrade:

- **Read the breaking changes** in the package's changelog or release notes for every major
  version you skip.
- **Find every caller.** Search each package that uses it, for example
  `grep -rn "require(\"tar\")" node_modules/app-builder-lib/out`, and check each call against those
  breaking changes. A call the changelog says changed is a break, even if every check passes.
- **Check the Node range.** A new major version often drops old Node releases. Brian's `engines`,
  the README and AGENTS.md must give the range every dependency accepts.

## Testing a dependency change

Run the usual checks (`npm run typecheck`, `npm run lint`, `npm test`), then these. Each one runs
code that the others do not.

- **The native rebuild, with nothing cached.** `@electron/rebuild` downloads Electron's headers only
  when `~/.electron-gyp` does not have them, so a warm cache skips `node-gyp`'s download and `tar`.
  Run it with an empty home folder:

  ```sh
  mkdir -p /tmp/empty-home && HOME=/tmp/empty-home node_modules/.bin/electron-rebuild -f -w better-sqlite3
  ```

- **Packaging.** `npm run package-check` makes a release build, packages it with
  `electron-builder --mac --dir`, and runs `scripts/check-package.mjs`, which fails if the app is
  missing a built file, holds a package other than the production dependency tree, or keeps a
  native file inside `app.asar`. The Package workflow runs the same steps in CI on every pull
  request that changes `package.json`, `package-lock.json` or the packaging files. CI starts with
  no `~/.electron-gyp`, so its native rebuild always downloads the headers. Do not cache that
  folder in CI.
- **Compare the packaged files with `main`** after a large change. Build both, then compare
  `npx asar list dist/mac-arm64/Brian.app/Contents/Resources/app.asar | sort`. The renderer bundle's
  name (`out/renderer/assets/index-<hash>.js`) changes between any two builds, so ignore it.

Some code no local run reaches. A Mac build downloads Electron as a zip, so electron-builder's own
`tar` calls never run, and `@electron/universal` runs only for universal builds. For those, reading
the calls is the check. Say which paths ran and which were only read, and wait for CI to pass
before calling the change done.

## Overrides

Every entry in `overrides` in `package.json` is listed here, with the reason and when it can go.
`test/dependencies.test.ts` fails when the two lists differ. A nested override is written
`parent > package`. Remove an override once no package asks for the old version: delete it, run
`npm install`, and check that `npm ls <package>` still shows only fixed versions.

| Override | Why | Remove when |
| --- | --- | --- |
| `@electron/rebuild > node-gyp` | `@electron/rebuild` asks for `node-gyp ^12.2.0`. `node-gyp` 12 calls `tar.extract()` with no file, which `tar` 8 refuses, and 13 is the release written for `tar` 8. | `@electron/rebuild` asks for `node-gyp` 13 or later. |
| `linkedom > htmlparser2` | `domutils` up to 4.0.2 has quadratic-time, stack-overflow and CPU problems on deeply nested or wide documents (GHSA-42h4-gpjh-8xhf and five more), and it ships: `web_fetch` parses pages from the web with `linkedom`. `linkedom` asks for `htmlparser2 ^10.1.0`, which takes `domutils ^3.2.2`, and no 3.x release is patched; `htmlparser2` 12 takes `^4.0.2`. `linkedom` uses only its `Parser`. 11 made it ESM-only, and the app's `require('linkedom')` loads it through Node's `require()` of ES modules, which Electron 44 supports. | `linkedom` asks for `htmlparser2` 11 or later. |
| `tar` | `tar` before 8.0.2 has symlink escapes, header injection and memory exhaustion (Dependabot #3–#19, #24, #25). `app-builder-lib` asks for `tar ^7.5.7`; its `tar.create()` and `tar.extract({ file })` calls are unchanged in 8. | `app-builder-lib` asks for `tar` 8.0.2 or later. |
| `minimatch@>=7.0.0 <11.0.8` | `minimatch` before 11.0.8 has a denial of service and an escaping bug (Dependabot #1, #2). `app-builder-lib` asks for `^10.2.5` and `@electron/universal` for `^9`. Neither calls the methods 11 removed. Copies before 7 (`glob@7`, `filelist`) have another API and are left alone. | `app-builder-lib` and `@electron/universal` ask for `minimatch` 11.0.8 or later. |
