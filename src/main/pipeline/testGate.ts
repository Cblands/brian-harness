import { fileTier } from '../github/diff';

/** Files that decide what the test command runs, whatever folder they are in. */
const TEST_SETTINGS = [
  // npm scripts: `npm test` is whatever this file says it is.
  /(^|\/)package\.json$/,
  // Test runners.
  /(^|\/)(vitest|vite|jest|playwright|cypress|karma|wdio|ava|nyc)\.config\.[cm]?[jt]sx?$/,
  /(^|\/)jest\.(setup|preset)\.[cm]?[jt]sx?$/,
  /(^|\/)\.(mocharc|nycrc|c8rc)(\.[a-z]+)?$/,
  /(^|\/)(pytest\.ini|tox\.ini|noxfile\.py|conftest\.py|setup\.cfg|pyproject\.toml|\.rspec|phpunit\.xml(\.dist)?)$/,
  // Task runners a test command usually goes through.
  /(^|\/)(makefile|gnumakefile|justfile|taskfile\.ya?ml|rakefile)$/,
];

/**
 * The changed files a fix may not touch unless a finding is about them: test files, and the files
 * that decide what the test command runs. The fix is committed only when the tests pass, and a fix
 * that edits a test, or points `npm test` at something else, would pass by changing the question.
 */
export function gatedChanges(changed: string[], findingPaths: string[]): string[] {
  return changed.filter((f) => (fileTier(f) === 1 || TEST_SETTINGS.some((re) => re.test(f.toLowerCase()))) && !findingPaths.includes(f));
}
