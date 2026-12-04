import type { AccountKind } from './accounts';
import type { Provider } from './providers';

export type BackendId = 'anthropic-api' | 'openai-api' | 'claude-cli' | 'codex-cli';

export function backendIdFor(provider: Provider, kind: AccountKind): BackendId {
  if (provider === 'anthropic') return kind === 'api' ? 'anthropic-api' : 'claude-cli';
  return kind === 'api' ? 'openai-api' : 'codex-cli';
}

export interface BackendStatus {
  id: BackendId;
  available: boolean;
  detail?: string;
}
