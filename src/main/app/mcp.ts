import { join } from 'node:path';
import { testEnv } from '../platform/testMode';
import { ulid } from 'ulid';
import type { ReviewAgentDeps } from '../github/reviewAgent';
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
export function wireMcpBridge(d: {
  core: Core;
  tools: ToolRegistry;
  /** The folder of the built main bundle (index.ts's __dirname), where mcp-server.js sits. */
  mainDir: string;
}): McpBridge {
  const { userDataDir } = d.core;
  const { tools, mainDir } = d;

  const mcpBridge = new McpBridge({
    registry: tools,
    dir: join(userDataDir, 'mcp-tokens'),
    serverScript: join(mainDir, 'mcp-server.js'),
    nodeBinary: process.execPath,
  });
  void mcpBridge.start();

  return mcpBridge;
}

/**
 * Brian's git tools for Claude Code agent runs. A run gets a bridge session whose run id points at
 * its checkout, so the repo tools act there and nowhere else; closing it forgets both.
 */
export function wireAgentGitTools(d: { mcpBridge: McpBridge }) {
  const checkouts = new Map<string, StageCheckout>();
  const open: ReviewAgentDeps['gitTools'] = async (checkout, tools) => {
    const id = ulid();
    checkouts.set(id, { cwd: checkout.cwd, testCommand: null, base: checkout.base });
    try {
      const session = await d.mcpBridge.session({ source: 'agent', conversationId: null, runId: `agent:${id}`, trusted: false }, tools);
      return {
        launch: session.launch,
        close: () => {
          session.close();
          checkouts.delete(id);
        },
      };
    } catch (e) {
      checkouts.delete(id);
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
