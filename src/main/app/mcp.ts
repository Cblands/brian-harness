import { join } from 'node:path';
import { McpBridge } from '../mcp/bridge';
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
