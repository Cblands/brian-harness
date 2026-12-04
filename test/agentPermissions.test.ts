import { describe, expect, it } from 'vitest';
import { folderRule, scopeAgentPermissions, secretDenyRules } from '../src/main/code/agentPermissions';
import { PASS_ALLOWED } from '../src/main/pipeline/modelPass';

describe('agent permissions', () => {
  it('turns bare Read / Edit / Write into rules scoped to the run folders and keeps the rest', () => {
    const s = scopeAgentPermissions({
      allowedTools: ['Read', 'Edit', 'Glob', 'Bash(git diff:*)'],
      dirs: ['/data dir/worktrees/w1', '/data dir/worktrees/other/'],
      dataDir: '/data dir',
      extraAllow: ['Bash(npm test)'],
    });
    expect(s.allowedTools).toEqual(['Glob', 'Bash(git diff:*)']);
    expect(s.allow).toEqual([
      'Read(//data dir/worktrees/w1/**)',
      'Read(//data dir/worktrees/other/**)',
      'Edit(//data dir/worktrees/w1/**)',
      'Edit(//data dir/worktrees/other/**)',
      'Bash(npm test)',
    ]);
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
      'Edit(//checkouts/web/**/.env)',
    ])
      expect(s.deny).toContain(r);
    expect(s.deny.some((r) => r.includes('.env.example'))).toBe(false);
  });

  // Claude Code runs cat, head and the like as read-only commands by itself, and keeps them inside the
  // working folders. An allow rule for one would approve `cat ~/.aws/credentials` as well.
  it('gives a pipeline pass no rule for a file-reading shell command', () => {
    expect(PASS_ALLOWED.filter((r) => r.startsWith('Bash(') && !r.startsWith('Bash(git '))).toEqual([]);
    expect(PASS_ALLOWED).toEqual(expect.arrayContaining(['Read', 'Glob', 'Grep', 'Bash(git diff:*)']));
  });
});
