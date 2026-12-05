import { z } from 'zod';
import type { ConfigExport, ImportSummary } from '@shared/types';
import type { Repos } from '../db/repos/index';
import { AUTONOMY_LABELS, AUTONOMY_LEVELS, autonomyRank, type AutonomyLevel } from '@shared/autonomy';
import { providerBaseUrl, providerId } from '@shared/ipc/common';
import type { Confirm, Confirmation } from '../platform/confirm';

/**
 * Portable setup: providers, models (with prices), personas, account *shells*, and the autonomy
 * level of every task kind (Settings › Autonomy).
 * Deliberately excludes secrets, CLI config dirs, cooldowns, usage and conversations, so a
 * file can be handed to a teammate who then adds their own credentials.
 */
export function exportConfig(repos: Repos): ConfigExport {
  return {
    format: 'brian-config',
    version: 1,
    exportedAt: Date.now(),
    providers: repos.providers.list().map(({ createdAt: _c, ...p }) => p),
    models: repos.models.list(),
    personas: repos.personas.list().map(({ id, name, systemPrompt }) => ({ id, name, systemPrompt })),
    accounts: repos.accounts.list().map((a) => ({
      id: a.id,
      provider: a.provider,
      kind: a.kind,
      label: a.label,
      enabled: a.enabled,
      priority: a.priority,
      budgetUsd: a.budgetUsd,
      budgetPeriod: a.budgetPeriod,
    })),
    autonomy: repos.autonomy.list().map((t) => ({ kind: t.kind, level: t.autonomy })),
  };
}

const price = z.number().min(0).nullable();
/** An id becomes part of a folder name (a CLI account's config folder), so it is letters, digits, `-` and `_`. */
const safeId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, 'an id is letters, digits, - and _ (max 64)');
/** Names are shown in the confirmation dialog: one line, no control characters. */
const name = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(/^\P{Cc}+$/u, 'one line of text');
const ImportFile = z.object({
  format: z.literal('brian-config'),
  version: z.literal(1),
  // A file may carry only some parts (e.g. just autonomy levels).
  providers: z
    .array(
      z.object({
        id: providerId,
        label: name(80),
        family: z.enum(['anthropic', 'openai']),
        baseUrl: providerBaseUrl.nullable(),
        builtin: z.boolean(),
        enabled: z.boolean(),
      }),
    )
    .max(200)
    .default([]),
  models: z
    .array(
      z.object({
        id: name(200),
        provider: providerId,
        displayName: name(200),
        inPrice: price,
        outPrice: price,
        cacheReadPrice: price,
        cacheWritePrice: price,
        contextWindow: z.number().int().positive().nullable(),
        source: z.enum(['seed', 'api', 'user']),
        enabled: z.boolean(),
      }),
    )
    .max(5000)
    .default([]),
  personas: z
    .array(z.object({ id: safeId, name: name(80), systemPrompt: z.string().max(100_000) }))
    .max(500)
    .default([]),
  accounts: z
    .array(
      z.object({
        id: safeId,
        provider: providerId,
        kind: z.enum(['api', 'cli']),
        label: name(80),
        enabled: z.boolean(),
        priority: z.number(),
        budgetUsd: z.number().positive().nullable(),
        budgetPeriod: z.enum(['day', 'week', 'month']),
      }),
    )
    .max(500)
    .default([]),
  autonomy: z
    .array(z.object({ kind: z.string().regex(/^[a-z0-9_]+(\.[a-zA-Z0-9_-]+)+$/), level: z.enum(AUTONOMY_LEVELS) }))
    .max(500)
    .default([]),
});

/** What a config file would change, worked out before anything is written. */
export interface ImportPlan {
  data: z.infer<typeof ImportFile>;
  /** The question asked before the file is applied. */
  question: Confirmation;
  /** Levels the file sets higher than they are. These are applied only after a yes to `raiseQuestion`. */
  raises: { kind: string; from: AutonomyLevel; to: AutonomyLevel }[];
  raiseQuestion: Confirmation | null;
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * Reads a config file and says what it would change, without changing anything. The file comes from
 * someone else, so it is checked like any other outside input: ids are plain, addresses are http(s),
 * and names are one line because they are shown in the dialog.
 */
export function planImport(repos: Repos, raw: unknown, fileName = 'this file'): ImportPlan {
  const parsed = ImportFile.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.length ? `${issue.path.join('.')}: ` : '';
    throw new Error(`Not a Brian config file: ${where}${issue?.message ?? 'invalid'}`);
  }
  const data = parsed.data;
  const lines: string[] = [];

  // The change that matters most goes first: a new address for a provider that already has keys.
  const known = new Map(repos.providers.list().map((p) => [p.id, p]));
  const accountsOf = (provider: string) => repos.accounts.list().filter((a) => a.provider === provider && a.kind === 'api').length;
  const added = data.providers.filter((p) => !known.has(p.id));
  for (const p of data.providers) {
    const cur = known.get(p.id);
    if (!cur || cur.builtin || p.baseUrl === cur.baseUrl) continue;
    const keys = accountsOf(p.id);
    lines.push(
      `Requests for ${cur.label}${keys ? `, with the API ${keys === 1 ? 'key of its account' : `keys of its ${keys} accounts`},` : ''} would go to ${p.baseUrl ?? 'the default address'}. They go to ${cur.baseUrl ?? 'the default address'} now.`,
    );
  }
  if (data.providers.length) {
    const news = added.map((p) => `${p.label} at ${p.baseUrl ?? 'the default address'}`);
    lines.push(`${count(data.providers.length, 'provider')}${news.length ? `, new: ${news.join('; ')}` : ''}`);
  }

  const providerIds = new Set([...known.keys(), ...data.providers.map((p) => p.id)]);
  const models = data.models.filter((m) => providerIds.has(m.provider));
  if (models.length) lines.push(`${count(models.length, 'model')} with ${models.length === 1 ? 'its price' : 'their prices'}`);

  const personas = new Map(repos.personas.list().map((p) => [p.id, p]));
  const replaced = data.personas.filter((p) => personas.has(p.id) && personas.get(p.id)!.systemPrompt !== p.systemPrompt);
  if (data.personas.length) {
    lines.push(
      `${count(data.personas.length, 'persona')}${replaced.length ? `, replacing the instructions of: ${replaced.map((p) => personas.get(p.id)!.name).join(', ')}` : ''}`,
    );
  }

  // A subscription (CLI) account only works with a built-in provider; the rest need a provider that exists or arrives with the file.
  const accounts = data.accounts.filter((a) => (a.kind === 'cli' ? known.get(a.provider)?.builtin === true : providerIds.has(a.provider)));
  const newAccounts = accounts.filter((a) => !repos.accounts.get(a.id)).length;
  if (accounts.length) lines.push(`${count(accounts.length, 'account')}${newAccounts ? ` (${newAccounts} new, added without credentials)` : ''}`);

  const raises: ImportPlan['raises'] = [];
  let lowered = 0;
  for (const t of data.autonomy) {
    const from = repos.autonomy.level(t.kind);
    if (autonomyRank(t.level) > autonomyRank(from)) raises.push({ kind: t.kind, from, to: t.level });
    else if (autonomyRank(t.level) < autonomyRank(from)) lowered++;
  }
  if (lowered) lines.push(`${count(lowered, 'autonomy level')} lowered`);
  if (raises.length) lines.push(`${count(raises.length, 'autonomy level')} raised, which is asked next`);

  const label = (l: AutonomyLevel) => AUTONOMY_LABELS[l].label;
  return {
    data,
    raises,
    question: {
      message: `Import ${fileName}?`,
      detail: lines.length ? `It would change:\n\n${lines.map((l) => `• ${l}`).join('\n')}` : 'It holds nothing Brian would change.',
      action: 'Import',
    },
    raiseQuestion: raises.length
      ? {
          message: `Raise ${count(raises.length, 'autonomy level')} as ${fileName} asks?`,
          detail: `${raises.map((r) => `• ${r.kind}: ${label(r.from)} → ${label(r.to)}`).join('\n')}\n\nA higher level lets Brian write to outside systems with less asking. Either way the rest of the file is imported.`,
          action: 'Raise',
          decline: 'Keep as they are',
        }
      : null,
  };
}

interface ImportDeps {
  repos: Repos;
  db: { transaction<T>(fn: () => T): () => T };
  /** Asks in the main process's own dialog. */
  confirm: Confirm;
  /** Gives a new CLI account an isolated (not yet logged-in) config dir. */
  allocateCliDir: (account: { id: string; provider: string }) => string;
}

/**
 * Shows what the file would change, and applies it after a yes; returns null after a no. Levels the
 * file would raise are a second question, and a no there imports everything else.
 *
 * Merges by id in one transaction. Existing accounts keep their credentials and config dirs; new
 * accounts arrive without either and show as needing credentials.
 */
export async function importConfig(d: ImportDeps, raw: unknown, fileName?: string): Promise<ImportSummary | null> {
  const { repos } = d;
  const plan = planImport(repos, raw, fileName);
  if (!(await d.confirm(plan.question))) return null;
  const agreed = new Set(plan.raiseQuestion && (await d.confirm(plan.raiseQuestion)) ? plan.raises.map((r) => r.kind) : []);
  const { data } = plan;
  const summary: ImportSummary = { providers: 0, models: 0, personas: 0, accounts: 0, autonomy: 0, autonomyRaised: 0, autonomyKept: 0 };
  d.db.transaction(() => {
    for (const p of data.providers) {
      repos.providers.upsert(p);
      summary.providers++;
    }
    for (const m of data.models) {
      if (!repos.providers.get(m.provider)) continue;
      repos.models.upsert(m);
      summary.models++;
    }
    for (const p of data.personas) {
      repos.personas.upsert(p);
      summary.personas++;
    }
    for (const a of data.accounts) {
      const provider = repos.providers.get(a.provider);
      if (!provider || (a.kind === 'cli' && !provider.builtin)) continue;
      const existing = repos.accounts.get(a.id);
      if (existing) {
        repos.accounts.update(a.id, { label: a.label, enabled: a.enabled, budgetUsd: a.budgetUsd, budgetPeriod: a.budgetPeriod });
      } else {
        repos.accounts.create({
          id: a.id,
          provider: a.provider,
          kind: a.kind,
          label: a.label,
          config: a.kind === 'cli' ? { configDir: d.allocateCliDir(a) } : {},
        });
        repos.accounts.update(a.id, { enabled: a.enabled, priority: a.priority, budgetUsd: a.budgetUsd, budgetPeriod: a.budgetPeriod });
      }
      summary.accounts++;
    }
    // Lower levels are taken as the file has them. A higher one needs the second yes, for that kind.
    for (const t of data.autonomy) {
      if (autonomyRank(t.level) > autonomyRank(repos.autonomy.level(t.kind))) {
        if (!agreed.has(t.kind)) {
          summary.autonomyKept++;
          continue;
        }
        summary.autonomyRaised++;
      }
      repos.autonomy.set(t.kind, t.level);
      summary.autonomy++;
    }
  })();
  return summary;
}
