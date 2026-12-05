import type { Account, AccountKind, BackendId, LoginState, ModelInfo, Provider, StreamEvent } from '@shared/types';
import type { ProcessRegistry } from '../platform/procs';
import type { ParsedWindow } from '../usage/planUsage';

/** One prior turn, reduced to text. Every backend can replay this regardless of who served it. */
export interface TranscriptTurn {
  role: 'user' | 'assistant';
  text: string;
}

/** Tool definitions exposed to the model (Brian's registry: built-ins + external MCP tools). */
export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/** Max tool calls in one turn (API backends); after that the model must answer. */
export const MAX_TOOL_CALLS = 25;

export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}

export interface TurnSkills {
  /** Anthropic API: container.skills (with the code execution tool). */
  anthropic?: { type: 'anthropic' | 'custom'; skill_id: string; version: string }[];
  /** OpenAI Responses: built-in tools (code_interpreter, web_search). */
  openaiTools?: string[];
  /** Claude Code: Skill tool on, file tools confined to attachDir. */
  claude?: { skillsDir: string } | null;
  /** Where files the model makes are saved (the conversation's attachments folder). */
  attachDir: string;
}

/** How a CLI reaches Brian's MCP server for one turn (see src/main/mcp/bridge.ts). */
export interface McpLaunch {
  /** The endpoint on 127.0.0.1. */
  url: string;
  /** The turn's bearer token. It goes to a CLI in its environment or in `configFile`, never on a command line. */
  token: string;
  /** A 0600 file in Claude Code's `--mcp-config` format that names the endpoint and the token. */
  configFile: string;
  /** Registry tool names this turn may call. */
  tools: string[];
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
  /**
   * Volatile text for this turn only (retrieved notes), sent after the prompt. The Anthropic API
   * sends it as its own block after the cache breakpoint on the prompt; other backends append it.
   */
  context?: string | null;
  /** CLI only: continue this backend session instead of replaying history. */
  resumeSessionId: string | null;
  /** API backends: tools for the native tool loop (empty/omitted = no tools). */
  tools?: ToolSpec[];
  /** API backends: executes one call (never throws; enforces timeouts and proposals). */
  runTool?(call: ToolCall): Promise<{ output: string; isError: boolean }>;
  /** CLI backends: Brian's MCP server for this turn (null = no tools). */
  mcp?: McpLaunch | null;
  /** Skills and provider tools the serving account runs with. */
  skills?: TurnSkills | null;
  /** claude-cli: --effort level; other backends ignore it. */
  effort?: string | null;
}

export interface ChatBackend {
  readonly id: BackendId;
  readonly provider: Provider;
  readonly kind: AccountKind;
  availability(): Promise<{ available: boolean; detail?: string }>;
  loginState(account: Account, secret: string | null): Promise<LoginState>;
  /** Signs the account's own login folder out with the tool's logout command (subscription accounts). */
  logout?(account: Account): Promise<void>;
  listModels(account: Account, secret: string | null): Promise<ModelInfo[]>;
  /** Exact input tokens for a request, when the provider can count them (null = can't). */
  countTokens?(req: TurnRequest): Promise<number | null>;
  /** Must end with exactly one `done` or `error` event and never throw. */
  stream(req: TurnRequest, signal: AbortSignal): AsyncIterable<StreamEvent>;
  /** Subscription limits for this account, if the backend can report them. Never throws. */
  /** `probe`: allowed to spend a tiny model turn when the free path has no numbers. */
  planUsage?(account: Account, opts?: { probe?: boolean }): Promise<PlanUsageResult>;
}

export type PlanUsageResult = { status: 'ok'; windows: ParsedWindow[]; observedAt: number } | { status: 'no_data' | 'error'; detail: string };

export interface BackendContext {
  userDataDir: string;
  /** Working directory for CLI subprocesses (empty, stable so sessions resume). */
  cliWorkDir: string;
  procs: ProcessRegistry;
  shellPath(): Promise<string>;
  /** Existing models table, used for CLI model lists and cost estimates. */
  knownModels(provider: Provider): ModelInfo[];
}

/** The prompt with this turn's context appended (backends that send one message). */
export function promptWithContext(req: Pick<TurnRequest, 'prompt' | 'context'>): string {
  return req.context ? `${req.prompt}\n\n${req.context}` : req.prompt;
}

/** Endpoint for an API account: account override, else the provider's base URL, else official. */
export function apiBaseUrl(account: Account): string | undefined {
  return account.config.baseUrl || account.providerBaseUrl || undefined;
}

/**
 * API key requirement: builtin providers need one; user-added providers may be keyless
 * (e.g. a local Ollama). SDKs insist on a value, so keyless requests send a placeholder.
 */
export function apiKeyFor(account: Account, secret: string | null): string {
  if (secret) return secret;
  if (account.providerBuiltin) throw new Error('No API key stored for this account');
  return 'not-needed';
}

/** Resolves an account's CLI config dir: explicit path, CLI default (null), or allocated. */
export function cliConfigDir(account: Account, ctx: BackendContext): string | null {
  if (account.config.configDir === null) return null;
  if (account.config.configDir) return account.config.configDir;
  const sub = account.family === 'anthropic' ? 'claude-accounts' : 'codex-accounts';
  return `${ctx.userDataDir}/${sub}/${account.id}`;
}
