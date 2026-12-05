import { AUTONOMY_LABELS, autonomyRank } from '@shared/autonomy';
import { historyDays, historyLabel } from '@shared/retention';
import type { InvokeChannel } from '@shared/ipc';
import { oneLine } from '@shared/untrusted';
import type { Repos } from '../db/repos/index';
import { parseMcpImport, type McpServerInput } from '../mcp/client';
import { normalizeSite } from '../oncall/providers/jsm';
import { clip } from '../platform/confirm';
import type { Confirmations } from './dispatch';

/**
 * What the tray popover may call: the channels its own screen uses (the data every window loads, the
 * inbox list and its row buttons). Settings, credentials, repositories and everything else answer
 * the main window only.
 */
export const POPOVER_CHANNELS: ReadonlySet<InvokeChannel> = new Set<InvokeChannel>([
  'accounts:list',
  'autonomy:list',
  'backends:status',
  'conversations:list',
  'inbox:count',
  'jobs:list',
  'models:list',
  'oncall:status',
  'personas:list',
  'providers:list',
  'skills:options',
  'tools:list',
  'inbox:list',
  'inbox:opened',
  'inbox:resolve',
  'inbox:resolveMany',
  'proposals:approve',
  'pipelineRuns:approve',
  'pipelineRuns:resume',
  'pipelineRuns:pause',
  'pipelineRuns:stop',
  'prs:reviewDefaults',
  'prs:commentReview',
  'prs:seen',
  'app:openMain',
  'app:hidePopover',
]);

const CLEARS = {
  credentials: 'Forget all credentials',
  brain: 'Clear the brain',
  chats: 'Clear chat history',
  metrics: 'Clear metrics and the audit log',
} as const;

const commandLine = (s: Pick<McpServerInput, 'command' | 'args'>) => [s.command ?? '', ...(s.args ?? [])].join(' ');

/** Marking an agent trusted lets its writes run with no approval: the same kind of decision as raising a level. */
const trustAgent = (name: string) => ({
  message: `Let the agent “${oneLine(name, 80)}” write without asking?`,
  detail:
    'A trusted agent’s writes run without your approval wherever the task kind is at Act with approval (Settings › Autonomy). The agent decides what to write from what it reads, and a pull request, an alert or a web page it reads can steer that.\n\nYou can untick Trusted again in the agent’s settings.',
  action: 'Trust this agent',
});

/**
 * The calls that wait for the user's yes in a main-process dialog, and the question each one asks.
 *
 * These are the calls with which a page could do lasting harm by itself: start a program, point
 * stored credentials at another host, let Brian act without asking, or erase data. (Writes to
 * outside systems are asked about where they are decided, in the proposals queue.) Each question is
 * written here from the request and from stored state, so it says what will happen, not what the
 * page would like it to say. A request that changes none of those things asks nothing.
 */
export function ipcConfirmations(
  repos: Pick<Repos, 'agents' | 'autonomy' | 'codeRepos' | 'providers' | 'mcpServers' | 'settings' | 'pipelineRuns' | 'prs'>,
): Confirmations {
  return {
    'autonomy:set': (r) => {
      if (autonomyRank(r.level) <= autonomyRank(repos.autonomy.level(r.kind))) return null;
      const label = repos.autonomy.list().find((t) => t.kind === r.kind)?.label ?? r.kind;
      return {
        message: `Raise “${label}” to ${AUTONOMY_LABELS[r.level].label}?`,
        detail: `${r.kind}: ${AUTONOMY_LABELS[r.level].explain}\n\nYou can lower it again in Settings › Autonomy.`,
        action: 'Raise',
      };
    },
    'mcp:create': (r) =>
      r.transport === 'stdio'
        ? {
            message: `Add the MCP server “${r.name}”?`,
            detail: `Brian will run this command on your Mac now, and again each time it starts:\n\n${commandLine(r)}`,
            action: 'Add and run',
          }
        : null,
    'mcp:import': (r) => {
      let servers: McpServerInput[];
      try {
        servers = parseMcpImport(r.json).filter((s) => s.transport === 'stdio');
      } catch {
        return null; // The handler reports what is wrong with the text.
      }
      if (!servers.length) return null;
      return {
        message: servers.length === 1 ? `Add the MCP server “${servers[0]!.name}”?` : `Add ${servers.length} MCP servers that run commands?`,
        detail: `Brian will run ${servers.length === 1 ? 'this command' : 'these commands'} on your Mac now, and again each time it starts:\n\n${servers.map((s) => `${s.name}: ${commandLine(s)}`).join('\n')}`,
        action: 'Add and run',
      };
    },
    'mcp:update': (r) => {
      const cur = repos.mcpServers.get(r.id);
      const p = r.patch;
      if (!cur || (p.command === undefined && p.args === undefined && p.env === undefined && p.transport === undefined)) return null;
      const next = { transport: p.transport ?? cur.transport, command: p.command ?? cur.command, args: p.args ?? cur.args };
      if (next.transport !== 'stdio') return null;
      return {
        message: `Change what the MCP server “${cur.name}” runs?`,
        detail: `Brian will run this command on your Mac${p.env ? ', with the environment values you entered' : ''}:\n\n${commandLine(next)}`,
        action: 'Change and run',
      };
    },
    'mcp:setTool': (r) => {
      const server = repos.mcpServers.get(r.id);
      const tool = server?.tools.find((t) => t.name === r.tool);
      if (!server || !tool) return null;
      const told = `${oneLine(tool.description, 600) || '(no description)'}\n\nInputs:\n${clip(JSON.stringify(tool.inputSchema, null, 2), 1200)}`;
      // A tool that only reads runs on a model's call with no proposal: saying so is a decision like raising a level.
      if (r.write === false && tool.write)
        return {
          message: `Let models call “${tool.name}” on ${server.name} without asking?`,
          detail: `You are saying this tool only reads. A model can then call it in any chat or agent run that has it switched on, and nothing asks you first. A tool that changes something should stay a write.\n\n${server.name} describes it as:\n\n${told}`,
          action: 'It only reads',
        };
      if (r.enabled === true && tool.review === 'changed')
        return {
          message: `Turn “${tool.name}” on ${server.name} back on?`,
          detail: `${server.name} changed this tool after you turned it on, so Brian switched it off. This is what a model is told about it now:\n\n${told}`,
          action: 'Turn on',
        };
      return null;
    },
    'accounts:create': (r) =>
      r.kind === 'cli' && typeof r.configDir === 'string'
        ? {
            message: `Use this folder for the ${r.provider === 'anthropic' ? 'Claude Code' : 'Codex'} account “${r.label}”?`,
            detail: `${r.configDir}\n\nThe CLI signs in from this folder and loads its settings from it, and settings can start programs. Brian also writes the account’s skills there. Choose a folder that only you write to.`,
            action: 'Use this folder',
          }
        : null,
    'agents:create': (r) => (r.trusted ? trustAgent(r.name) : null),
    'agents:update': (r) => {
      const cur = repos.agents.get(r.id);
      return cur && !cur.trusted && r.patch.trusted ? trustAgent(r.patch.name ?? cur.name) : null;
    },
    'repos:update': (r) => {
      const cur = repos.codeRepos.get(r.id);
      if (!cur) return null;
      const changed = (['setupCommand', 'testCommand', 'lintCommand'] as const).filter((k) => r.patch[k] && r.patch[k] !== cur[k]);
      if (!changed.length) return null;
      return {
        message: `Let Brian run ${changed.length === 1 ? 'this command' : 'these commands'} for ${cur.slug}?`,
        detail: `${changed.map((k) => `${k.replace('Command', '')}: ${r.patch[k]}`).join('\n')}\n\nBrian runs them in its worktrees of ${cur.slug}, during pipelines and on-call fixes, in a sandbox: no home folder, and no network except for setup.${
          repos.autonomy.atLeast('code.run', 'propose') ? '' : '\n\nNothing runs yet: code.run is set to Observe (Settings › Autonomy).'
        }`,
        action: 'Save',
      };
    },
    'providers:update': (r) => {
      const cur = repos.providers.get(r.id);
      const next = r.patch.baseUrl;
      if (!cur || !next || next === cur.baseUrl) return null;
      return {
        message: `Send ${cur.label} requests to another address?`,
        detail: `Every request for ${cur.label}, with the API key of its accounts, will go to:\n\n${next}\n\n${cur.baseUrl ? `It is ${cur.baseUrl} now.` : 'It is the provider’s own address now.'}`,
        action: 'Change address',
      };
    },
    'oncall:setSettings': (r) => {
      if (r?.atlassianSite === undefined) return null;
      const next = normalizeSite(r.atlassianSite);
      const cur = repos.settings.get('atlassian_site') ?? '';
      if (!next || next === cur) return null;
      return {
        message: `Use ${next} as your Atlassian site?`,
        detail: `Brian will send your Atlassian email and API token to ${next} to read and change alerts.${cur ? `\n\nIt is ${cur} now.` : ''}`,
        action: 'Use this site',
      };
    },
    'retention:set': (r) => {
      // Read the way the clean-up reads it: a stored value that makes no sense is a year there, and must be one here.
      const cur = historyDays(repos.settings.get('history_days'));
      // Keeping more deletes nothing. 0 is "forever", the longest there is.
      if (r.days === 0 || (cur !== 0 && r.days >= cur)) return null;
      return {
        message: `Delete history older than ${historyLabel(r.days)}?`,
        detail: `Activity events (the Metrics view), usage and cost records (the Usage view, and the cost shown on older chats) and the records of finished agent and pipeline runs older than ${historyLabel(r.days)} are deleted now, and from now on as they reach that age. Chats, notes, pull requests, alerts and the audit log are kept.\n\nThis cannot be undone. It is ${historyLabel(cur)} now.`,
        action: 'Delete older history',
      };
    },
    'pipelineRuns:approve': (r) => {
      const run = repos.pipelineRuns.get(r.runId);
      if (!run) return null;
      const pr = repos.prs.get(run.prId);
      return {
        message: `Continue the pipeline “${run.pipeline.name}”${pr ? ` on ${pr.repo}#${pr.number}` : ''}?`,
        detail: `${run.waitReason ?? 'It is waiting for you.'}\n\nThe stages that follow run at the levels set in the pipeline and in Settings › Autonomy.`,
        action: 'Continue',
      };
    },
    'app:reset': () => ({
      message: 'Erase everything Brian stores on this Mac?',
      detail: 'Brian restarts and empties its data folder: accounts and keys, chats, the brain, reviews, settings. This cannot be undone.',
      action: 'Erase and restart',
    }),
    'data:clear': (r) => ({ message: `${CLEARS[r.what]}?`, detail: 'This cannot be undone.', action: CLEARS[r.what] }),
  };
}
