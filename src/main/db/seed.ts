import type { ModelInfo } from '@shared/types';

type Seed = Omit<ModelInfo, 'source' | 'enabled'>;

// Anthropic: first-party API rates (claude-api skill, cached 2026-06-24). Cache writes are
// the 5-minute TTL rate (1.25x input); cache reads 0.1x input except Fable 5.1 (0.025x) and
// Opus 5.5 ($0.20).
// OpenAI: developers.openai.com/api/docs/pricing as read on 2026-09-28 through a page
// summariser, so treat as unverified. OpenAI has no separate cache-write charge.
export const SEED_MODELS: Seed[] = [
  {
    id: 'claude-fable-5-1',
    provider: 'anthropic',
    displayName: 'Claude Fable 5.1',
    inPrice: 10,
    outPrice: 50,
    cacheReadPrice: 0.25,
    cacheWritePrice: 12.5,
    contextWindow: 1_000_000,
  },
  {
    id: 'claude-opus-5-5',
    provider: 'anthropic',
    displayName: 'Claude Opus 5.5',
    inPrice: 4,
    outPrice: 20,
    cacheReadPrice: 0.2,
    cacheWritePrice: 5,
    contextWindow: 1_000_000,
  },
  {
    id: 'claude-opus-5',
    provider: 'anthropic',
    displayName: 'Claude Opus 5',
    inPrice: 5,
    outPrice: 25,
    cacheReadPrice: 0.5,
    cacheWritePrice: 6.25,
    contextWindow: 1_000_000,
  },
  {
    id: 'claude-sonnet-5',
    provider: 'anthropic',
    displayName: 'Claude Sonnet 5',
    inPrice: 2,
    outPrice: 10,
    cacheReadPrice: 0.2,
    cacheWritePrice: 2.5,
    contextWindow: 1_000_000,
  },
  {
    id: 'claude-haiku-4-5',
    provider: 'anthropic',
    displayName: 'Claude Haiku 4.5',
    inPrice: 1,
    outPrice: 5,
    cacheReadPrice: 0.1,
    cacheWritePrice: 1.25,
    contextWindow: 200_000,
  },
  { id: 'gpt-6-astra', provider: 'openai', displayName: 'GPT-6 Astra', inPrice: 10, outPrice: 50, cacheReadPrice: 1, cacheWritePrice: 0, contextWindow: null },
  { id: 'gpt-6-sol', provider: 'openai', displayName: 'GPT-6 Sol', inPrice: 2, outPrice: 10, cacheReadPrice: 0.2, cacheWritePrice: 0, contextWindow: null },
  {
    id: 'gpt-6-luna',
    provider: 'openai',
    displayName: 'GPT-6 Luna',
    inPrice: 0.1,
    outPrice: 0.5,
    cacheReadPrice: 0.01,
    cacheWritePrice: 0,
    contextWindow: null,
  },
  { id: 'gpt-5.5', provider: 'openai', displayName: 'GPT-5.5', inPrice: 5, outPrice: 30, cacheReadPrice: 0.5, cacheWritePrice: 0, contextWindow: 272_000 },
  {
    id: 'gpt-5.4-mini',
    provider: 'openai',
    displayName: 'GPT-5.4 mini',
    inPrice: 0.75,
    outPrice: 4.5,
    cacheReadPrice: 0.075,
    cacheWritePrice: 0,
    contextWindow: 272_000,
  },
  {
    id: 'gpt-5.3-codex',
    provider: 'openai',
    displayName: 'GPT-5.3 Codex',
    inPrice: 1.75,
    outPrice: 14,
    cacheReadPrice: 0.175,
    cacheWritePrice: 0,
    contextWindow: null,
  },
];

export const DEFAULT_PERSONAS = [
  { name: 'Default', systemPrompt: '' },
  {
    name: 'Concise engineer',
    systemPrompt:
      'You are a senior software engineer. Answer concisely and concretely. Prefer code and specifics over general advice. Say so when you are unsure.',
  },
];

/** Default settings, seeded so the settings UI can list them. */
export const DEFAULT_SETTINGS: Record<string, string> = {
  cheap_provider_id: 'anthropic',
  cheap_model_id: 'claude-haiku-4-5',
  cheap_model_account_id: '',
  embedding_account_id: '',
  budget_notify_threshold: '0.8',
  theme: 'system',
  usage_sync_minutes: '1440',
  limit_skip_threshold: '0.95',
  github_teammates: '[]',
  github_teams: '[]',
  github_owners: '[]',
  github_poll_minutes: '3',
  github_max_diff_chars: '200000',
  github_review_mode: 'agent',
  github_review_effort: 'high',
  github_auto_teammates: '1',
  github_include_bots: '0',
  github_starred: '[]',
  github_team_members: '',
  github_baseline_at: '',
  inbox_quiet_hours: JSON.stringify({ enabled: true, start: '19:00', end: '08:00', weekends: true }),
  pr_review_account_id: '',
  pr_review_provider_id: '',
  pr_review_model_id: '',
};
