import { z } from 'zod';
import type { AutonomyLevel } from '@shared/autonomy';
import { redactSecrets } from '@shared/redact';
import type { BrianToolInfo } from '@shared/tools';
import type { ToolSpec } from '../backends/types';
import type { Proposals } from '../autonomy/proposals';
import { argumentsPreview } from '../autonomy/preview';
import type { Tracker } from '../metrics/metrics';

/** Who is calling a tool: a chat turn or an agent run (agents carry their trust flag). */
export interface ToolCtx {
  source: 'chat' | 'agent';
  conversationId: string | null;
  agentId?: string | null;
  runId?: string | null;
  trusted?: boolean;
  signal?: AbortSignal;
  /** Caps a run's tool use (on-call investigations): calls allowed, used so far, and a deadline. Shared by reference. */
  budget?: ToolBudget;
  /** A pipeline stage's own autonomy limit: a write this run asks for is held to it, like the stage's own writes. */
  cap?: AutonomyLevel | null;
}

export interface ToolBudget {
  maxCalls: number;
  used: number;
  /** After this (epoch ms) calls are refused so the model writes up what it has. */
  deadline: number | null;
  /**
   * Dollars the run may spend on its model (absent or 0: no limit), and what it has spent. The
   * orchestrator keeps `costUsd` current after every step of a turn on an API account.
   */
  maxCostUsd?: number | null;
  costUsd?: number;
}

/**
 * One tool. Read-only tools run directly; a tool with a `taskKind` is a
 * write and never runs directly: its call becomes a proposal, and the autonomy dial decides.
 */
export interface ToolDef<I = unknown> {
  name: string;
  description: string;
  inputSchema: z.ZodType<I>;
  /** JSON Schema sent to models; defaults to the zod schema converted. */
  jsonSchema?: Record<string, unknown>;
  readOnly: boolean;
  taskKind?: string;
  /** 'brian' for built-ins, 'mcp:<server>' for external servers. */
  source: string;
  /** Read tools: the result text. Write tools: called by the proposal executor after approval. */
  run(input: I, ctx: ToolCtx): Promise<string>;
  /** Write tools: title and Markdown preview for the proposal. */
  describeWrite?(input: I): { title: string; preview: string };
  /** Not offered in the chat and agent pickers (e.g. pipeline-only tools bound to a stage's checkout). */
  hidden?: boolean;
  /** Overrides the 60 s call timeout (e.g. running a repo's tests). */
  timeoutMs?: number;
}

export const TOOL_TIMEOUT_MS = 60_000;
export const MAX_RESULT_CHARS = 100_000;

export interface ToolResult {
  output: string;
  isError: boolean;
}

/** Tool names are what models see: letters, digits, _ and - only (both APIs' rule), max 64. */
export function toolNameOk(name: string): boolean {
  return /^[a-zA-Z0-9_-]{1,64}$/.test(name);
}

/**
 * The single tool registry: built-ins plus external MCP tools. API backends call `call()`
 * in-process; CLI backends reach the same `call()` through Brian's stdio MCP server bridge.
 */
export class ToolRegistry {
  private readonly tools = new Map<string, ToolDef<never>>();

  constructor(
    private readonly deps: {
      proposals?: Pick<Proposals, 'propose' | 'register' | 'has'>;
      tracker?: Pick<Tracker, 'track'>;
    } = {},
  ) {}

  /** Late wiring (the proposals queue is built after the orchestrator that uses this registry). */
  attachProposals(proposals: Pick<Proposals, 'propose' | 'register' | 'has'>): void {
    this.deps.proposals = proposals;
    for (const t of this.tools.values()) if (t.taskKind && !proposals.has(t.taskKind)) this.registerExecutor(t);
  }

  register<I>(t: ToolDef<I>): void {
    if (!toolNameOk(t.name)) throw new Error(`Invalid tool name ${t.name}`);
    this.tools.set(t.name, t as unknown as ToolDef<never>);
    if (t.taskKind && this.deps.proposals && !this.deps.proposals.has(t.taskKind)) this.registerExecutor(t as unknown as ToolDef<never>);
  }

  /** Removes every tool from one source (an MCP server reconnecting or removed). */
  unregisterSource(source: string): void {
    for (const [name, t] of this.tools) if (t.source === source) this.tools.delete(name);
  }

  get(name: string): ToolDef<unknown> | null {
    return (this.tools.get(name) as ToolDef<unknown> | undefined) ?? null;
  }

  list(): BrianToolInfo[] {
    return [...this.tools.values()]
      .filter((t) => !t.hidden)
      .map((t) => ({ name: t.name, description: t.description, source: t.source, readOnly: t.readOnly, taskKind: t.taskKind ?? null }))
      .sort((a, b) => a.source.localeCompare(b.source) || a.name.localeCompare(b.name));
  }

  /** Model-facing specs for these names (unknown names are skipped). */
  specs(names: string[]): ToolSpec[] {
    return names
      .map((n) => this.tools.get(n))
      .filter((t): t is ToolDef<never> => !!t)
      .map((t) => ({ name: t.name, description: t.description, inputSchema: t.jsonSchema ?? jsonSchemaOf(t.inputSchema) }));
  }

  /** Validates and runs one call (never throws): reads directly, writes via proposals, 60 s timeout. */
  async call(name: string, rawInput: unknown, ctx: ToolCtx): Promise<ToolResult> {
    const t = this.tools.get(name) as ToolDef<unknown> | undefined;
    const started = Date.now();
    const done = (r: ToolResult): ToolResult => {
      this.deps.tracker?.track('mcp_tool_call', {
        refKind: ctx.agentId ? 'agent' : 'conversation',
        refId: ctx.agentId ?? ctx.conversationId,
        meta: { tool: name, source: ctx.source, toolSource: t?.source ?? 'unknown', isError: r.isError, ms: Date.now() - started, write: !!t?.taskKind },
      });
      // A tool result is stored with the message and sent to the model: tokens with a known shape are replaced in every one
      // (by shape only, since many results are source code). Log tools redact in full before this (oncall/logs/types.ts).
      const output = redactSecrets(r.output.length > MAX_RESULT_CHARS ? `${r.output.slice(0, MAX_RESULT_CHARS)}\n… (truncated)` : r.output, { code: true });
      return { output, isError: r.isError };
    };
    if (!t) return done({ output: `Unknown tool ${name}`, isError: true });
    const b = ctx.budget;
    if (b && b.used >= b.maxCalls)
      return done({
        output: `Tool budget used up (${b.maxCalls} calls). Write the report now with what you have, and list what you could not check.`,
        isError: true,
      });
    if (b?.deadline && Date.now() > b.deadline)
      return done({ output: 'Time budget used up. Write the report now with what you have, and list what you could not check.', isError: true });
    if (b?.maxCostUsd && (b.costUsd ?? 0) >= b.maxCostUsd)
      return done({
        output: `Cost budget used up ($${b.maxCostUsd.toFixed(2)}). Write the report now with what you have, and list what you could not check.`,
        isError: true,
      });
    if (b) b.used++;
    const parsed = t.inputSchema.safeParse(rawInput ?? {});
    if (!parsed.success) return done({ output: `Invalid input for ${name}: ${parsed.error.message}`, isError: true });
    try {
      if (t.taskKind) return done(await this.propose(t, parsed.data, ctx));
      const output = await withTimeout(t.run(parsed.data, ctx), t.timeoutMs ?? TOOL_TIMEOUT_MS, ctx.signal, name);
      return done({ output, isError: false });
    } catch (e) {
      return done({ output: e instanceof Error ? e.message : String(e), isError: true });
    }
  }

  private async propose(t: ToolDef<unknown>, input: unknown, ctx: ToolCtx): Promise<ToolResult> {
    if (!this.deps.proposals) return { output: `${t.name} writes, and writes are not available here`, isError: true };
    const d = t.describeWrite?.(input) ?? { title: `${t.name}`, preview: `\`${t.name}\` with:\n\n\`\`\`json\n${argumentsPreview(input)}\n\`\`\`` };
    try {
      const r = await this.deps.proposals.propose({
        taskKind: t.taskKind!,
        action: { tool: t.name, input },
        title: d.title,
        preview: d.preview,
        source: { kind: ctx.source, id: ctx.runId ?? ctx.conversationId },
        agent: ctx.source === 'agent' && ctx.agentId ? { id: ctx.agentId, trusted: !!ctx.trusted } : null,
        cap: ctx.cap ?? null,
      });
      if (r.executed) return { output: typeof r.result === 'string' ? r.result : JSON.stringify(r.result ?? 'Done'), isError: false };
      return {
        output: `Not done yet: proposed to the user as "${d.title}" (proposal ${r.proposal.id}); it waits in their Inbox for approval (${t.taskKind} autonomy). Tell the user it is waiting for them.`,
        isError: false,
      };
    } catch (e) {
      return { output: `Not allowed: ${e instanceof Error ? e.message : String(e)}`, isError: true };
    }
  }

  /** Write tools execute through their own proposal executor after approval. */
  private registerExecutor(t: ToolDef<never>): void {
    const tool = t as unknown as ToolDef<unknown>;
    this.deps.proposals!.register({
      taskKind: t.taskKind!,
      integration: t.taskKind!.split('.')[0] ?? 'tool',
      schema: z.object({ tool: z.string(), input: z.unknown() }),
      run: async (a, ctx) => {
        const current = this.get(a.tool) ?? tool;
        const input = current.inputSchema.parse(a.input);
        ctx.job.log(`Running ${current.name}`);
        return withTimeout(
          current.run(input, { source: ctx.actor === 'agent' ? 'agent' : 'chat', conversationId: null, signal: ctx.job.signal }),
          TOOL_TIMEOUT_MS,
          ctx.job.signal,
          current.name,
        );
      },
      describe: (_a, r) => (typeof r === 'string' ? r.slice(0, 200) : `${t.name} done`),
    });
  }
}

export function jsonSchemaOf(schema: z.ZodType): Record<string, unknown> {
  const s = z.toJSONSchema(schema, { unrepresentable: 'any' }) as Record<string, unknown>;
  delete s.$schema;
  return s;
}

async function withTimeout<T>(p: Promise<T>, ms: number, signal: AbortSignal | undefined, name: string): Promise<T> {
  let timer: NodeJS.Timeout | null = null;
  let onAbort: (() => void) | null = null;
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, rej) => {
        timer = setTimeout(() => rej(new Error(`${name} timed out after ${Math.round(ms / 1000)} s`)), ms);
        if (signal) {
          onAbort = () => rej(new Error('Aborted'));
          if (signal.aborted) onAbort();
          else signal.addEventListener('abort', onAbort, { once: true });
        }
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
  }
}
