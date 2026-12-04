import type { Proposals } from '../autonomy/proposals';
import type { Brain } from '../brain';
import type { GhClient } from '../github/client';
import { registerBuiltins } from '../tools/builtins';
import { ToolRegistry } from '../tools/registry';
import type { Core } from './context';

/** The registry every tool lands in (built-ins, pipeline repo tools, log sources, MCP servers). */
export function wireToolRegistry(d: { core: Core }): ToolRegistry {
  const { tracker } = d.core;

  const tools = new ToolRegistry({ tracker });

  return tools;
}

/** The proposals queue behind tool writes, and Brian's built-in tools. */
export function wireBuiltinTools(d: { core: Core; tools: ToolRegistry; proposals: Proposals; gh: GhClient; brain: Brain }): void {
  const { repos, db } = d.core;
  const { tools, proposals, gh, brain } = d;

  tools.attachProposals(proposals);
  registerBuiltins(tools, { repos, db, gh, brainSearch: brain.search });
}
