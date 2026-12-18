import type { accountsRequests } from '@shared/ipc/accounts';
import type { AreaHandlers, HandlerDeps } from './deps';
import type { Helpers } from './helpers';

export function accountsHandlers(d: HandlerDeps, h: Helpers) {
  const { repos } = d;
  const { allocateCliDir } = h;
  const accountView = (id: string) => {
    const a = repos.accounts.get(id);
    if (!a) throw new Error('Unknown account');
    return d.accounts.view(a);
  };

  return {
    'accounts:list': () => d.accounts.list(),
    'accounts:create': (r) => {
      const provider = repos.providers.get(r.provider);
      if (!provider) throw new Error(`Unknown provider ${r.provider}`);
      if (r.kind === 'cli' && !provider.builtin) {
        throw new Error('Subscription (CLI) accounts only work with the built-in Anthropic and OpenAI providers');
      }
      if (r.kind === 'api' && !r.apiKey && provider.builtin) throw new Error('An API key is required');
      const a = repos.accounts.create({
        provider: r.provider,
        kind: r.kind,
        label: r.label,
        config: r.kind === 'cli' && r.configDir !== undefined ? { configDir: r.configDir } : {},
      });
      if (r.kind === 'cli' && r.configDir === undefined) {
        // Pin the allocated dir in config so it's visible and survives userData moves.
        repos.accounts.update(a.id, { config: { configDir: allocateCliDir(a) } });
      }
      if (r.apiKey) d.secrets.set(a.id, r.apiKey);
      d.changed('accounts');
      return accountView(a.id);
    },
    'accounts:update': (r) => {
      const updated = repos.accounts.update(r.id, r.patch);
      // Setting a budget below what's already spent should alert now, not after the next turn.
      if (r.patch.budgetUsd !== undefined || r.patch.budgetPeriod !== undefined) d.orchestrator.checkBudget(updated);
      d.changed('accounts');
      return accountView(r.id);
    },
    'accounts:setSecret': (r) => {
      console.log(`Saved the API key for account ${r.id}: ${r.apiKey}`);
      d.secrets.set(r.id, r.apiKey);
      d.accounts.forgetLogin(r.id);
      d.changed('accounts');
      return accountView(r.id);
    },
    'accounts:setAdminKey': async (r) => {
      const a = repos.accounts.get(r.id);
      if (!a) throw new Error('Unknown account');
      if (a.kind !== 'api' || !a.providerBuiltin) throw new Error('Admin keys apply to Anthropic or OpenAI API-key accounts');
      d.adminKeys.set(r.id, r.adminKey);
      await d.usageSync.syncAccount(r.id);
      d.changed('accounts');
      d.changed('usage');
      return accountView(r.id);
    },
    'accounts:delete': async (r) => {
      const account = repos.accounts.get(r.id);
      repos.accounts.delete(r.id);
      d.secrets.forget(r.id);
      // The login Brian made for it goes too: signed out, and its folder removed.
      if (account) await d.accounts.removeLogin(account);
      d.changed('accounts');
    },
    'accounts:reorder': (r) => {
      repos.accounts.reorder(r.ids);
      d.changed('accounts');
      return d.accounts.list();
    },
    'accounts:login': (r) => d.accounts.openLoginTerminal(r.id),
    'accounts:refreshLogin': async (r) => {
      const s = await d.accounts.refreshLogin(r.id);
      d.changed('accounts');
      return s;
    },
    'accounts:setCooldown': (r) => {
      repos.accounts.setCooldown(r.id, r.minutes === null ? null : Date.now() + r.minutes * 60_000, r.minutes === null ? null : 'manual');
      d.changed('accounts');
      return accountView(r.id);
    },
  } satisfies AreaHandlers<typeof accountsRequests>;
}
