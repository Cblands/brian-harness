import type { ModelInfo } from '@shared/types';

type Seed = Pick<ModelInfo, 'id' | 'provider' | 'displayName' | 'contextWindow'>;

// Built-in models. Their prices live in prices.json (bundled per release, with a source URL
// and date per row): Anthropic first-party API rates (claude-api skill, cached 2026-06-24;
// cache writes at the 5-minute TTL rate); OpenAI's pricing page as read on 2026-09-28 through
// a summariser, so treat those as unverified. OpenAI has no separate cache-write charge.
export const SEED_MODELS: Seed[] = [
  { id: 'claude-fable-5-1', provider: 'anthropic', displayName: 'Claude Fable 5.1', contextWindow: 1_000_000 },
  { id: 'claude-opus-5-5', provider: 'anthropic', displayName: 'Claude Opus 5.5', contextWindow: 1_000_000 },
  { id: 'claude-opus-5', provider: 'anthropic', displayName: 'Claude Opus 5', contextWindow: 1_000_000 },
  { id: 'claude-sonnet-5', provider: 'anthropic', displayName: 'Claude Sonnet 5', contextWindow: 1_000_000 },
  { id: 'claude-haiku-4-5', provider: 'anthropic', displayName: 'Claude Haiku 4.5', contextWindow: 200_000 },
  { id: 'gpt-6-astra', provider: 'openai', displayName: 'GPT-6 Astra', contextWindow: null },
  { id: 'gpt-6-sol', provider: 'openai', displayName: 'GPT-6 Sol', contextWindow: null },
  { id: 'gpt-6-luna', provider: 'openai', displayName: 'GPT-6 Luna', contextWindow: null },
  { id: 'gpt-5.5', provider: 'openai', displayName: 'GPT-5.5', contextWindow: 272_000 },
  { id: 'gpt-5.4-mini', provider: 'openai', displayName: 'GPT-5.4 mini', contextWindow: 272_000 },
  { id: 'gpt-5.3-codex', provider: 'openai', displayName: 'GPT-5.3 Codex', contextWindow: null },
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
  models_refresh_days: '7',
  inbox_quiet_hours: JSON.stringify({ enabled: true, start: '19:00', end: '08:00', weekends: true }),
  pr_review_account_id: '',
  pr_review_provider_id: '',
  pr_review_model_id: '',
};
