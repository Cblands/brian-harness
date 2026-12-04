import { join } from 'node:path';
import { shell } from 'electron';
import type { Inbox } from '../inbox/inbox';
import type { NotificationCenter } from '../inbox/notifications';
import { McpBridge } from '../mcp/bridge';
import { McpClients } from '../mcp/client';
import { resolveShellPath } from '../platform/shellEnv';
import type { ToolRegistry } from '../tools/registry';
import type { Core } from './context';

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

/** The MCP servers the user connected: their tools join the registry. */
export function wireMcpClients(d: { core: Core; tools: ToolRegistry; notifier: NotificationCenter; inbox: Inbox }): McpClients {
  const { repos, keyedSecrets, push } = d.core;
  const { tools, notifier, inbox } = d;

  const mcp = new McpClients({
    repos,
    registry: tools,
    secrets: keyedSecrets,
    // Smoke tests stand in for the browser: follow the authorization redirect directly.
    openExternal: (url) =>
      process.env.BRIAN_TEST === '1' && process.env.BRIAN_OAUTH_AUTOAPPROVE === '1' ? void fetch(url).catch(() => {}) : shell.openExternal(url),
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
