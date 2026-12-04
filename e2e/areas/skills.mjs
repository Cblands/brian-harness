import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { check } from '../lib/check.mjs';
import { sleep } from '../lib/wait.mjs';

/**
 * Skills: write one in Settings › Tools & skills, sync it to an isolated Claude Code account,
 * and the composer's Skills chip, which is gated by the skills.use autonomy level.
 */
export async function skills({ outDir, page, invoke, shot, nav, tab, acct }) {
  const cliDir = join(outDir, 'profile-agents', 'claude-accounts', 'skills-test');
  const cli = await invoke('accounts:create', { provider: 'anthropic', kind: 'cli', label: 'Isolated Claude', configDir: cliDir });
  await nav('Settings');
  await tab('Tools & skills');
  await sleep(300);
  await page.getByRole('button', { name: '+ New skill' }).click();
  await page.getByLabel('Skill name').fill('release-notes');
  await page.getByLabel('Skill description').fill('Use when writing release notes for a change.');
  await page.getByRole('button', { name: 'Create' }).click();
  await sleep(600);
  await page.locator('[data-target^="cli:"]').getByRole('checkbox').click();
  await page.locator('[data-target^="cli:"] .chip.ok').waitFor({ timeout: 10_000 });
  await shot('settings-skills');
  const md = join(cliDir, 'skills', 'release-notes', 'SKILL.md');
  const written = existsSync(md) && readFileSync(md, 'utf8').includes('name: release-notes');
  const [skill] = await invoke('skills:list');
  check(
    'Settings › Skills: a skill created in the editor syncs to a Claude Code account as <config dir>/skills/<name>/SKILL.md',
    written && skill?.syncs[0]?.status === 'ok',
    `${written} ${skill?.syncs[0]?.status} ${skill?.syncs[0]?.error ?? ''}`,
  );

  const conv = await invoke('conversations:create', { accountId: acct.id, providerId: 'mockai', modelId: 'mock-large' });
  await nav('Chat');
  await page.locator('.convs li').first().click();
  await sleep(400);
  const off = await page.getByTestId('skills-chip').textContent();
  // "Skills off" names its switch and takes you there.
  await page.getByTestId('skills-chip').click();
  await sleep(400);
  const disabled = (await page.getByRole('tab', { name: 'Autonomy', selected: true }).count()) === 1;
  await nav('Chat');
  await page.locator('.convs li').first().click();
  await invoke('autonomy:set', { kind: 'skills.use', level: 'act_with_approval' });
  await sleep(500);
  await page.getByTestId('skills-chip').click();
  await sleep(300);
  const xlsx = page.getByRole('dialog', { name: 'Skills' }).locator('[data-skill="builtin:anthropic-api:xlsx"]');
  const reason = await xlsx.textContent();
  const xlsxDisabled = await xlsx.getByRole('checkbox').isDisabled();
  await shot('chat-skills');
  await page.keyboard.press('Escape');
  check(
    'Skills chip: "Skills off" while skills.use is Observe, and clicking it opens Settings › Autonomy; once raised, options the account cannot run are disabled with the reason',
    off === 'Skills off' && disabled && xlsxDisabled && /can't run it/.test(reason ?? ''),
    `${off} opensAutonomy=${disabled} | ${reason}`,
  );
  await invoke('autonomy:set', { kind: 'skills.use', level: 'observe' });
  await invoke('skills:delete', { id: skill.id });
  check('deleting a skill removes its synced folder', !existsSync(join(cliDir, 'skills', 'release-notes')));
  await invoke('accounts:delete', { id: cli.id });
  void conv;
}
