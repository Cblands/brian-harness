import { join } from 'node:path';
import { testEnv } from '../platform/testMode';
import { ulid } from 'ulid';
import type { AgentToolSession } from '../code/worktreeAgent';
import type { Inbox } from '../inbox/inbox';
import type { NotificationCenter } from '../inbox/notifications';
import { McpBridge } from '../mcp/bridge';
import { McpClients } from '../mcp/client';
import { resolveShellPath } from '../platform/shellEnv';
import type { StageCheckout } from '../pipeline/tools';
import type { ToolRegistry } from '../tools/registry';
import type { Core } from './context';
import { openExternalSafe } from './openExternal';

/** Brian's own MCP server for the CLI backends: the bridge that hands them Brian's tools. */
export function wireMcpBridge(d: { core: Core; tools: ToolRegistry }): McpBridge {
  const { userDataDir } = d.core;

  const mcpBridge = new McpBridge({ registry: d.tools, dir: join(userDataDir, 'mcp-tokens') });
  void mcpBridge.start();

  return mcpBridge;
}

/**
 * Brian's repository tools for Claude Code agent runs, which have no shell: git with fixed arguments,
 * and the repository's test and lint commands in the sandbox. A run gets a bridge session whose run
 * id points at its checkout, so the tools act there and nowhere else; closing it forgets both and
 * stops a command still running there.
 */
export function wireAgentTools(d: { mcpBridge: McpBridge }) {
  const checkouts = new Map<string, StageCheckout>();
  const open: AgentToolSession = async (checkout, tools) => {
    const id = ulid();
    const ended = new AbortController();
    const forget = () => {
      ended.abort();
      checkouts.delete(id);
    };
    checkouts.set(id, {
      cwd: checkout.cwd,
      testCommand: checkout.testCommand ?? null,
      lintCommand: checkout.lintCommand ?? null,
      base: checkout.base,
      signal: ended.signal,
    });
    try {
      const session = await d.mcpBridge.session({ source: 'agent', conversationId: null, runId: `agent:${id}`, trusted: false }, tools);
      return {
        launch: session.launch,
        close: () => {
          session.close();
          forget();
        },
      };
    } catch (e) {
      forget();
      throw e;
    }
  };
  return { checkouts, open };
}

/** The MCP servers the user connected: their tools join the registry. */
export function wireMcpClients(d: { core: Core; tools: ToolRegistry; notifier: NotificationCenter; inbox: Inbox }): McpClients {
  const { repos, keyedSecrets, push } = d.core;
  const { tools, notifier, inbox } = d;

  const mcp = new McpClients({
    repos,
    registry: tools,
    secrets: keyedSecrets,
    // Smoke tests stand in for the browser: follow the authorization redirect directly.
    openExternal: (url) => (testEnv('BRIAN_OAUTH_AUTOAPPROVE') === '1' ? void fetch(url).catch(() => {}) : void openExternalSafe(url)),
    notifier,
    shellPath: resolveShellPath,
    onChanged: () => {
      push.send('mcp:changed', undefined);
      inbox.changed();
    },
  });
  void mcp.startAll();

  return mcp;
}
