import { backendIdFor, type Account, type BackendId, type BackendStatus } from '@shared/types';
import { AnthropicApiBackend } from './anthropic-api';
import { ClaudeCliBackend } from './claude-cli';
import { CodexCliBackend } from './codex-cli';
import { OpenAIApiBackend } from './openai-api';
import type { BackendContext, ChatBackend } from './types';

export class BackendRegistry {
  private readonly backends: Map<BackendId, ChatBackend>;

  constructor(ctx: BackendContext, overrides: Partial<Record<BackendId, ChatBackend>> = {}) {
    const all: ChatBackend[] = [
      overrides['anthropic-api'] ?? new AnthropicApiBackend(ctx),
      overrides['openai-api'] ?? new OpenAIApiBackend(ctx),
      overrides['claude-cli'] ?? new ClaudeCliBackend(ctx),
      overrides['codex-cli'] ?? new CodexCliBackend(ctx),
    ];
    this.backends = new Map(all.map((b) => [b.id, b]));
  }

  get(id: BackendId): ChatBackend {
    return this.backends.get(id)!;
  }

  forAccount(account: Account): ChatBackend {
    return this.backends.get(backendIdFor(account.provider, account.kind))!;
  }

  async status(): Promise<BackendStatus[]> {
    return Promise.all([...this.backends.values()].map(async (b) => ({ id: b.id, ...(await b.availability()) })));
  }
}
