// Run by `npm run dist` after the release build, before packaging: fails if a test hook or a test
// switch is still in the built files. A release is built with BRIAN_RELEASE=1, which compiles them
// out (src/main/platform/testMode.ts); this is the check that it worked, and that nobody added a
// switch that is read around that file.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** The only `BRIAN_` names a release may contain, and why. */
const ALLOWED = new Set([
  'BRIAN_USER_DATA', // a documented option: use another data folder
  'BRIAN_MCP_TOKEN', // set by Brian for a Codex run: the turn's token for Brian's own MCP server
  'BRIAN_MCP_PREFIX', // a constant's name in the code, not a variable that is read
]);
const FORBIDDEN = ['__harnessTest', 'ELECTRON_RENDERER_URL'];

function files(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : /\.(js|cjs|mjs|html)$/.test(name) ? [path] : [];
  });
}

/** What is wrong with these built files, as lines to print; empty when they are fit to ship. */
export function releaseProblems(outDir) {
  const problems = [];
  const built = ['main', 'preload', 'renderer'].flatMap((part) => files(join(outDir, part)));
  if (!built.some((f) => f.endsWith(join('main', 'index.js')))) problems.push(`${outDir} holds no build of the main process`);
  for (const file of built) {
    const text = readFileSync(file, 'utf8');
    const switches = new Set((text.match(/\bBRIAN_[A-Z][A-Z0-9_]*\b/g) ?? []).filter((name) => !ALLOWED.has(name)));
    for (const name of switches) problems.push(`${file}: the test switch ${name} is in the release build`);
    for (const word of FORBIDDEN) if (text.includes(word)) problems.push(`${file}: ${word} is in the release build`);
  }
  return problems;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  const problems = releaseProblems(process.argv[2] ?? 'out');
  if (problems.length) {
    console.error(
      `Not fit to ship:\n${problems.map((p) => `- ${p}`).join('\n')}\nBuild with BRIAN_RELEASE=1, and read test switches only through src/main/platform/testMode.ts.`,
    );
    process.exit(1);
  }
  console.log('Release build: no test hooks or test switches.');
}
