import { describe, expect, it } from 'vitest';
import { folderRule, scopeAgentPermissions, secretDenyRules } from '../src/main/code/agentPermissions';
import { EDIT_TOOLS, READ_TOOLS } from '../src/main/code/worktreeAgent';
import { CONFLICT_GIT_TOOLS } from '../src/main/github/conflicts';
import { AGENT_GIT_TOOLS, codingAgentTools } from '../src/main/pipeline/tools';

describe('agent permissions', () => {
  it('turns bare Read / Edit / Write into rules scoped to the run folders and keeps the rest', () => {
    const s = scopeAgentPermissions({
      allowedTools: ['Read', 'Edit', 'Glob'],
      dirs: ['/data dir/worktrees/w1', '/data dir/worktrees/other/'],
      dataDir: '/data dir',
    });
    expect(s.allowedTools).toEqual(['Glob']);
    expect(s.allow).toEqual([
      'Read(//data dir/worktrees/w1/**)',
      'Read(//data dir/worktrees/other/**)',
      'Edit(//data dir/worktrees/w1/**)',
      'Edit(//data dir/worktrees/other/**)',
    ]);
    // A checkout's link to its clone may be read, never rewritten: git would follow it to a folder with settings of its own.
    expect(s.deny).toEqual(
      expect.arrayContaining(['Edit(//data dir/worktrees/w1/.git)', 'Write(//data dir/worktrees/w1/.git/**)', 'Write(//data dir/worktrees/other/.git)']),
    );
    expect(s.deny.filter((r) => r.startsWith('Read(') && /\/\.git(\)|\/)/.test(r))).toEqual([]);
  });

  it('denies credentials under home and in the data folder, but never the worktrees', () => {
    const deny = secretDenyRules('/data dir');
    for (const r of [
      'Read(~/.ssh/**)',
      'Read(~/.aws/**)',
      'Read(~/.config/gh/**)',
      'Read(~/.claude/**)',
      'Read(~/.codex/**)',
      'Edit(~/.netrc)',
      'Write(~/.git-credentials)',
    ])
      expect(deny).toContain(r);
    expect(deny).toContain(folderRule('Read', '/data dir/claude-accounts'));
    expect(deny).toContain('Read(//data dir/harness.db)');
    expect(deny.some((r) => r.includes('worktrees'))).toBe(false);
    expect(secretDenyRules(null).some((r) => r.includes('harness.db'))).toBe(false);
  });

  it('denies the credentials a deny list is easy to forget: cloud logins, shell history, tokens', () => {
    const deny = secretDenyRules(null);
    for (const r of [
      'Read(~/.config/gcloud/**)',
      'Read(~/.azure/**)',
      'Read(~/.terraform.d/**)',
      'Read(~/.vault-token)',
      'Read(~/.zsh_history)',
      'Read(~/.bash_history)',
    ])
      expect(deny).toContain(r);
  });

  it('denies environment files anywhere in the run folders, and not the example file', () => {
    const s = scopeAgentPermissions({ allowedTools: ['Read', 'Edit'], dirs: ['/data dir/worktrees/w1', '/checkouts/web/'], dataDir: null });
    for (const r of [
      'Read(//data dir/worktrees/w1/**/.env)',
      'Read(//data dir/worktrees/w1/**/.env.local)',
      'Read(//checkouts/web/**/.env)',
      'Read(//checkouts/web/**/.env.production)',
      // direnv's file: it exports the same kind of values.
      'Read(//checkouts/web/**/.envrc)',
      'Edit(//checkouts/web/**/.env)',
    ])
      expect(s.deny).toContain(r);
    expect(s.deny.some((r) => r.includes('.env.example'))).toBe(false);
  });

  // A shell rule such as `Bash(npm test:*)` matches any arguments, and an agent that can edit package.json
  // decides what `npm test` runs. So no agent has a shell: git and the repository's commands are Brian's tools.
  it('gives no agent a shell: file tools, git with fixed arguments, and the commands in the sandbox', () => {
    expect(READ_TOOLS).toEqual(['Read', 'Glob', 'Grep']);
    expect(EDIT_TOOLS).toEqual(['Read', 'Edit', 'Write', 'Glob', 'Grep']);
    expect(AGENT_GIT_TOOLS).toEqual(['repo_diff', 'repo_log', 'repo_show', 'repo_blame']);
    expect(CONFLICT_GIT_TOOLS).toEqual(['repo_changes', 'repo_log', 'repo_show', 'repo_blame']);
    expect(codingAgentTools({ testCommand: 'npm test', lintCommand: null })).toEqual(['repo_log', 'repo_show', 'repo_blame', 'repo_changes', 'run_tests']);
    expect(codingAgentTools({ base: 'origin/main', testCommand: null, lintCommand: 'npm run lint' })).toEqual([
      'repo_diff',
      'repo_log',
      'repo_show',
      'repo_blame',
      'repo_changes',
      'run_lint',
    ]);
  });
});
