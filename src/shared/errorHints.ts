/**
 * A plain-language next step for errors we recognise (null when there isn't one). Used in
 * process logs and next to failures in the UI.
 */
export function errorHint(error: string | null | undefined): string | null {
  if (!error) return null;
  const e = error;
  const tooOld = /Claude Code ([\d.]+) does not support this model; version ([\d.]+) or newer is required/i.exec(e);
  if (tooOld) {
    return `Your Claude Code CLI (${tooOld[1]}) is too old for this model (needs ${tooOld[2]}+). Settings › General › Command-line tools shows the exact update command (Homebrew's stable claude-code cask can trail new releases; claude-code@latest has them), or Retry with another model.`;
  }
  if (/claude CLI not found/i.test(e)) return 'Install Claude Code (`brew install claude-code`), then Retry.';
  if (/codex CLI not found/i.test(e)) return 'Install the Codex CLI, then Retry.';
  if (/gh is not installed/i.test(e)) return 'Install the GitHub CLI (`brew install gh`), then Retry.';
  if (/gh is not logged in/i.test(e)) return 'Run `gh auth login` in a terminal, then Retry.';
  if (/needs login|not logged in|log in again|authentication_error|invalid api key|401/i.test(e))
    return 'Sign the account in again in Settings › Accounts, then Retry.';
  if (/usage limit|rate limit|limit reached|429/i.test(e))
    return 'The account hit its usage limit. Wait for it to reset (see Usage), or Retry with another account.';
  if (/model.*(not found|does not exist|not_found)|unknown model/i.test(e)) return 'The model is not available to this account. Retry with another model.';
  if (/Line could not be resolved/i.test(e)) return 'A comment points at a line GitHub cannot place. Untick or edit that comment and post again.';
  if (/changed on GitHub since the merge was prepared|non-fast-forward/i.test(e)) return 'Someone pushed to the branch. Run the conflict resolution again.';
  if (/left conflict markers/i.test(e)) return 'Inspect the worktree, or Retry (optionally with a stronger model).';
  if (/No unresolved review threads/i.test(e)) return 'Nothing to do: all review threads are resolved.';
  if (/diff exceeded the maximum number of (lines|files)/i.test(e))
    return 'GitHub refuses to return diffs this large, so this PR cannot be reviewed from its diff. Review it on GitHub or locally.';
  if (/Interrupted \(app quit\)/i.test(e)) return 'Brian quit while this was running. Retry.';
  if (/didn't answer within|HTTP 50[234]|Bad Gateway|Service Unavailable|Gateway Time-?out/i.test(e)) {
    return 'GitHub was slow or unavailable (large searches with CI status can time out). Brian retries with smaller pages; Refresh to try again now.';
  }
  if (/timed? ?out|did not finish within|ETIMEDOUT/i.test(e)) return 'It timed out. Retry.';
  return null;
}
