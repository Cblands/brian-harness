import { describe, expect, it } from 'vitest';
import { READ_ONLY_SHELL_RULES, folderRule, scopeAgentPermissions, secretDenyRules } from '../src/main/code/agentPermissions';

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

  it('allows only read-only shell commands (no sed, rg or find)', () => {
    expect(READ_ONLY_SHELL_RULES).toEqual(['Bash(cat:*)', 'Bash(head:*)', 'Bash(tail:*)', 'Bash(wc:*)', 'Bash(ls:*)']);
  });
});
