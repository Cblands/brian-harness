import type { mcpRequests } from '@shared/ipc/mcp';
import type { AreaHandlers, HandlerDeps } from './deps';

export function mcpHandlers(d: HandlerDeps) {
  return {
    'mcp:list': () => d.mcp.list(),
    'mcp:create': (r) => {
      const s = d.mcp.create(r);
      void d.mcp.connect(s.id).catch(() => {});
      return s;
    },
    'mcp:update': (r) => d.mcp.update(r.id, r.patch),
    'mcp:delete': (r) => d.mcp.remove(r.id),
    'mcp:connect': async (r) => {
      await d.mcp.connect(r.id).catch(() => {});
      return d.mcp.list().find((s) => s.id === r.id)!;
    },
    'mcp:disconnect': async (r) => {
      await d.mcp.disconnect(r.id);
      return d.mcp.list().find((s) => s.id === r.id)!;
    },
    'mcp:login': (r) => d.mcp.login(r.id),
    'mcp:logout': (r) => d.mcp.logout(r.id),
    'mcp:setTool': (r) => d.mcp.setTool(r.id, r.tool, { enabled: r.enabled, write: r.write }),
    'mcp:import': (r) => {
      const added = d.mcp.importJson(r.json);
      for (const s of added) void d.mcp.connect(s.id).catch(() => {});
      return added;
    },
  } satisfies AreaHandlers<typeof mcpRequests>;
}
