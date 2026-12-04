import type { Account, AccountKind, BackendId, LoginState, ModelInfo, Provider, StreamEvent } from '@shared/types';
import type { ProcessRegistry } from '../platform/procs';

/** One prior turn, reduced to text. Every backend can replay this regardless of who served it. */
export interface TranscriptTurn {
  role: 'user' | 'assistant';
  text: string;
}

export interface TurnRequest {
  account: Account;
  /** Decrypted API key for api accounts; null for cli accounts. */
  secret: string | null;
  /** null = backend default model. */
  model: string | null;
  /** Stable system prefix. */
  system: string | null;
  /** Completed turns before this one, oldest first. */
  history: TranscriptTurn[];
  prompt: string;
  /** CLI only: continue this backend session instead of replaying history. */
  resumeSessionId: string | null;
}

export interface ChatBackend {
  readonly id: BackendId;
  readonly provider: Provider;
  readonly kind: AccountKind;
  availability(): Promise<{ available: boolean; detail?: string }>;
  loginState(account: Account, secret: string | null): Promise<LoginState>;
  listModels(account: Account, secret: string | null): Promise<ModelInfo[]>;
  /** Must end with exactly one `done` or `error` event and never throw. */
  stream(req: TurnRequest, signal: AbortSignal): AsyncIterable<StreamEvent>;
}

export interface BackendContext {
  userDataDir: string;
  /** Working directory for CLI subprocesses (empty, stable so sessions resume). */
  cliWorkDir: string;
  procs: ProcessRegistry;
  shellPath(): Promise<string>;
  /** Existing models table, used for CLI model lists and cost estimates. */
  knownModels(provider: Provider): ModelInfo[];
}

/** Endpoint for an API account: account override, else official. */
export function apiBaseUrl(account: Account): string | undefined {
  return account.config.baseUrl || undefined;
}

/** API accounts need a stored key. */
export function apiKeyFor(secret: string | null): string {
  if (secret) return secret;
  throw new Error('No API key stored for this account');
}

/** Resolves an account's CLI config dir: explicit path, CLI default (null), or allocated. */
export function cliConfigDir(account: Account, ctx: BackendContext): string | null {
  if (account.config.configDir === null) return null;
  if (account.config.configDir) return account.config.configDir;
  const sub = account.provider === 'anthropic' ? 'claude-accounts' : 'codex-accounts';
  return `${ctx.userDataDir}/${sub}/${account.id}`;
}
