import type { AgentCheckout, AgentToolSession } from '../../src/main/code/worktreeAgent';

/** Stands in for Brian's MCP server: records which tools a Claude Code run was given for which checkout. */
export function recordingAgentTools(): { open: AgentToolSession; sessions: { checkout: AgentCheckout; tools: string[]; open: boolean }[] } {
  const sessions: { checkout: AgentCheckout; tools: string[]; open: boolean }[] = [];
  return {
    sessions,
    open: async (checkout, tools) => {
      const session = { checkout, tools, open: true };
      sessions.push(session);
      return { launch: { url: 'http://127.0.0.1:1/mcp', token: 't', configFile: '/data/mcp-tokens/a.json', tools }, close: () => void (session.open = false) };
    },
  };
}
