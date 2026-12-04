import { z } from 'zod';
import type { ConfigExport, ImportSummary } from '@shared/types';
import type { Repos } from '../db/repos/index';
import { AUTONOMY_LEVELS, autonomyRank } from '@shared/autonomy';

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
const ImportFile = z.object({
  format: z.literal('brian-config'),
  version: z.literal(1),
  // A file may carry only some parts (e.g. just autonomy levels).
  providers: z
    .array(
      z.object({
        id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,39}$/),
        label: z.string().min(1),
        family: z.enum(['anthropic', 'openai']),
        baseUrl: z.string().nullable(),
        builtin: z.boolean(),
        enabled: z.boolean(),
      }),
    )
    .default([]),
  models: z
    .array(
      z.object({
        id: z.string().min(1),
        provider: z.string().min(1),
        displayName: z.string().min(1),
        inPrice: price,
        outPrice: price,
        cacheReadPrice: price,
        cacheWritePrice: price,
        contextWindow: z.number().int().positive().nullable(),
        source: z.enum(['seed', 'api', 'user']),
        enabled: z.boolean(),
      }),
    )
    .default([]),
  personas: z.array(z.object({ id: z.string().min(1), name: z.string().min(1), systemPrompt: z.string() })).default([]),
  accounts: z
    .array(
      z.object({
        id: z.string().min(1),
        provider: z.string().min(1),
        kind: z.enum(['api', 'cli']),
        label: z.string().min(1),
        enabled: z.boolean(),
        priority: z.number(),
        budgetUsd: z.number().positive().nullable(),
        budgetPeriod: z.enum(['day', 'week', 'month']),
      }),
    )
    .default([]),
  autonomy: z
    .array(z.object({ kind: z.string().regex(/^[a-z0-9_]+(\.[a-zA-Z0-9_-]+)+$/), level: z.enum(AUTONOMY_LEVELS) }))
    .max(500)
    .default([]),
});

/**
 * Merges by id in one transaction. Existing accounts keep their credentials and config
 * dirs; new accounts arrive without either and show as needing credentials.
 * `allocateCliDir` gives new CLI accounts an isolated (not yet logged-in) config dir.
 */
export function importConfig(
  repos: Repos,
  raw: unknown,
  allocateCliDir: (account: { id: string; provider: string }) => string,
  db: { transaction<T>(fn: () => T): () => T },
): ImportSummary {
  const parsed = ImportFile.safeParse(raw);
  if (!parsed.success) throw new Error(`Not a Brian config file: ${parsed.error.issues[0]?.message ?? 'invalid'}`);
  const data = parsed.data;
  const summary: ImportSummary = { providers: 0, models: 0, personas: 0, accounts: 0, autonomy: 0, autonomyRaised: 0 };
  db.transaction(() => {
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
          config: a.kind === 'cli' ? { configDir: allocateCliDir(a) } : {},
        });
        repos.accounts.update(a.id, { enabled: a.enabled, priority: a.priority, budgetUsd: a.budgetUsd, budgetPeriod: a.budgetPeriod });
      }
      summary.accounts++;
    }
    // Levels exactly as the file has them (importing is the explicit choice to adopt them).
    for (const t of data.autonomy) {
      if (autonomyRank(t.level) > autonomyRank(repos.autonomy.level(t.kind))) summary.autonomyRaised++;
      repos.autonomy.set(t.kind, t.level);
      summary.autonomy++;
    }
  })();
  return summary;
}
