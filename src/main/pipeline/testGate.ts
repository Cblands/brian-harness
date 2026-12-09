import type { Finding } from '@shared/pipelines';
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
 * The changed files a reader should look at first when the tests passing is the reason to trust a
 * change: the tests themselves, and the files that decide what the test command runs.
 */
export function testFilesAmong(changed: string[]): { tests: string[]; settings: string[] } {
  const settings = changed.filter((f) => TEST_SETTINGS.some((re) => re.test(f.toLowerCase())));
  return { tests: changed.filter((f) => !settings.includes(f) && fileTier(f) === 1), settings };
}

/**
 * The changed files a fix may not touch unless a finding is about them: test files, and the files
 * that decide what the test command runs. The fix is committed only when the tests pass, and a fix
 * that edits a test, or points `npm test` at something else, would pass by changing the question.
 *
 * Any finding about a test file lets the fix change that file. A file that decides what the test
 * command runs is let through only by a finding of the review itself. The later findings come from
 * text other people wrote (a validator reading reviewers' comments, a comment, a CI log), and one
 * that named `package.json` would otherwise switch the gate off for the file that defines it.
 */
export function gatedChanges(changed: string[], findings: Pick<Finding, 'path' | 'source' | 'isNew'>[]): string[] {
  return changed.filter((f) => {
    const settings = TEST_SETTINGS.some((re) => re.test(f.toLowerCase()));
    if (!settings && fileTier(f) !== 1) return false;
    return !findings.some((x) => x.path === f && (!settings || (x.source === 'review' && !x.isNew)));
  });
}
