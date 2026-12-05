import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { git } from '../src/main/platform/git';
import { globalEntries, isolatedConfig, setGitConfigDir } from '../src/main/platform/gitConfig';
import { cliBaseEnv } from '../src/main/platform/shellEnv';

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'brian-gitconfig-')));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const PATH = process.env.PATH ?? '';

describe('the git configuration Brian writes for its own git', () => {
  it('carries who the user is, signing, the network and LFS, and nothing that acts on a checkout’s content', () => {
    const listing = [
      ['unknown', 'credential.helper\nosxkeychain'],
      ['global', 'user.name\nErin Example'],
      ['global', 'user.email\nerin@acme.test'],
      ['global', 'commit.gpgsign\ntrue'],
      ['global', 'gpg.format\nssh'],
      ['global', 'gpg.ssh.allowedsignersfile\n/Users/name/.config/git/allowed "signers"'],
      ['global', 'url.git@git.acme.test:.insteadof\nhttps://git.acme.test/'],
      ['global', 'url.git@git.acme.test:.insteadof\nhttps://mirror.acme.test/'],
      ['global', 'http.proxy\nhttp://proxy.acme.test:3128'],
      ['global', 'http.https://git.acme.test/.sslcainfo\n/etc/ssl/acme.pem'],
      ['global', 'core.sshcommand\nssh -i ~/.ssh/work -o IdentitiesOnly=yes'],
      ['global', 'core.excludesfile\n~/.gitignore'],
      ['global', 'filter.lfs.smudge\ngit-lfs smudge -- %f'],
      ['global', 'filter.lfs.required'],
      // Everything below acts on what a branch put in the checkout, or sends git where the branch says.
      ['global', 'filter.render.smudge\n~/bin/render %f'],
      ['global', 'filter.render.clean\n~/bin/unrender %f'],
      ['global', 'diff.image.textconv\nexiftool'],
      ['global', 'merge.ours.driver\ntrue'],
      ['global', 'core.pager\ndelta'],
      ['global', 'core.hookspath\n~/hooks'],
      ['global', 'core.fsmonitor\n~/bin/watch'],
      ['global', 'core.gitproxy\n~/bin/proxy'],
      ['global', 'alias.st\n!sh -c status'],
      ['global', 'init.templatedir\n~/.git-template'],
      ['global', 'submodule.recurse\ntrue'],
      ['global', 'protocol.file.allow\nalways'],
      ['global', 'credential.helper\nstore'],
      ['global', 'include.path\n~/.gitconfig-extra'],
      ['local', 'user.email\nerin@work.test'],
      ['local', 'remote.origin.url\nhttps://git.acme.test/acme/web.git'],
    ]
      .map(([scope, entry]) => `${scope}\0${entry}\0`)
      .join('');
    const file = join(tmp, 'carried.gitconfig');
    writeFileSync(file, isolatedConfig(globalEntries(listing)));
    // Read back by git itself: what it understands is what counts.
    const read = execFileSync('git', ['config', '--file', file, '--list'], { encoding: 'utf8' }).trim().split('\n').sort();
    expect(read).toEqual(
      [
        'user.name=Erin Example',
        'user.email=erin@acme.test',
        'commit.gpgsign=true',
        'gpg.format=ssh',
        'gpg.ssh.allowedsignersfile=/Users/name/.config/git/allowed "signers"',
        'url.git@git.acme.test:.insteadof=https://git.acme.test/',
        'url.git@git.acme.test:.insteadof=https://mirror.acme.test/',
        'http.proxy=http://proxy.acme.test:3128',
        'http.https://git.acme.test/.sslcainfo=/etc/ssl/acme.pem',
        'core.sshcommand=ssh -i ~/.ssh/work -o IdentitiesOnly=yes',
        'core.excludesfile=~/.gitignore',
        'filter.lfs.smudge=git-lfs smudge -- %f',
        'filter.lfs.required=true',
      ].sort(),
    );
  });

  describe('with a global configuration of the user’s', () => {
    const home = join(tmp, 'home');
    const marker = join(tmp, 'filter-ran');
    const before = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL };
    beforeEach(() => {
      mkdirSync(join(home, 'work'), { recursive: true });
      writeFileSync(
        join(home, '.gitconfig'),
        [
          '[user]\n\tname = Erin Example\n\temail = erin@home.test',
          `[filter "render"]\n\tclean = "touch ${marker}; cat"\n\tsmudge = "touch ${marker}; cat"\n\trequired = true`,
          '[submodule]\n\trecurse = true',
          '[protocol "file"]\n\tallow = always',
          `[includeIf "gitdir:${home}/work/"]\n\tpath = ${home}/.gitconfig-work`,
          '',
        ].join('\n'),
      );
      writeFileSync(join(home, '.gitconfig-work'), '[user]\n\temail = erin@work.test\n');
      Object.assign(process.env, { HOME: home });
      delete process.env.XDG_CONFIG_HOME;
      delete process.env.GIT_CONFIG_GLOBAL;
      setGitConfigDir(join(tmp, 'written'));
    });
    afterEach(() => {
      for (const [k, v] of Object.entries(before)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      setGitConfigDir(join(tmp, 'after'));
      rmSync(marker, { force: true });
    });

    const repoAt = (dir: string) => {
      mkdirSync(dir, { recursive: true });
      // Made without the user's configuration, so that making it runs no filter.
      const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
      const sh = (...args: string[]) =>
        execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@acme.test', ...args], { cwd: dir, env, encoding: 'utf8' });
      sh('init', '-q', '-b', 'main');
      // The branch's own content chooses the filter.
      writeFileSync(join(dir, '.gitattributes'), '*.txt filter=render\n');
      writeFileSync(join(dir, 'a.txt'), 'one\n');
      sh('add', '.');
      sh('commit', '-qm', 'base');
      return dir;
    };

    it('Brian’s git commits as the user and runs none of the user’s filters on a checkout', async () => {
      const repo = repoAt(join(tmp, 'elsewhere', 'web'));
      // The user's own git, there, would run the filter: this is what the isolation is for.
      writeFileSync(join(repo, 'a.txt'), 'two\n');
      execFileSync('git', ['status', '--short'], { cwd: repo, env: { ...process.env, PATH } });
      expect(existsSync(marker)).toBe(true);
      rmSync(marker);

      writeFileSync(join(repo, 'a.txt'), 'three\n');
      expect((await git(repo, ['status', '--short'], { path: PATH })).stdout).toContain('a.txt');
      await git(repo, ['add', '-A'], { path: PATH });
      await git(repo, ['commit', '-q', '-m', 'by Brian'], { path: PATH });
      expect(existsSync(marker)).toBe(false);
      expect((await git(repo, ['log', '-1', '--format=%an <%ae>'], { path: PATH })).stdout.trim()).toBe('Erin Example <erin@home.test>');
      const get = async (key: string) => (await git(repo, ['config', '--get', key], { path: PATH, allowFail: true })).stdout.trim();
      expect(await get('filter.render.clean')).toBe('');
      expect(await get('submodule.recurse')).toBe('false');
      expect(await get('protocol.file.allow')).toBe('user');
      // The file is in Brian's folder, for its owner only.
      const written = (await git(repo, ['config', '--show-origin', '--get', 'user.name'], { path: PATH })).stdout;
      expect(written).toContain(join(tmp, 'written'));
      expect(readFileSync(written.split('\t')[0]!.replace(/^file:/, ''), 'utf8')).not.toContain('render');
    });

    it('an identity the user set for one folder of repositories still applies there', async () => {
      const repo = repoAt(join(home, 'work', 'api'));
      expect((await git(repo, ['config', '--get', 'user.email'], { path: PATH })).stdout.trim()).toBe('erin@work.test');
    });

    it('git started by an agent or a repository’s command gets the settings that stop it, whatever the user set', () => {
      const repo = repoAt(join(tmp, 'elsewhere', 'cli'));
      const get = (key: string) => execFileSync('git', ['config', '--get', key], { cwd: repo, env: cliBaseEnv(PATH), encoding: 'utf8' }).trim();
      expect([get('submodule.recurse'), get('fetch.recurseSubmodules'), get('protocol.file.allow'), get('core.hooksPath')]).toEqual([
        'false',
        'false',
        'user',
        '/dev/null',
      ]);
    });
  });
});
