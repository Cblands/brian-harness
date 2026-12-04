import type { Brain } from '../brain';
import { Orchestrator } from '../chat/orchestrator';
import type { NotificationCenter } from '../inbox/notifications';
import type { McpBridge } from '../mcp/bridge';
import { AccountsService } from '../providers/accounts';
import { ModelCatalog } from '../providers/catalog';
import type { SkillsService } from '../skills/service';
import type { ToolRegistry } from '../tools/registry';
import { UsageSync } from '../usage/usageSync';
import type { Core, Ref } from './context';

/** Provider accounts and the usage sync that keeps their spend and limits current. */
export function wireAccounts(d: { core: Core }) {
  const { repos, registry, secrets, adminKeys, ctx, changed } = d.core;

  const accounts = new AccountsService(repos, registry, secrets, adminKeys, ctx, () => changed('accounts'));
  const usageSync = new UsageSync({
    repos,
    registry,
    adminKeys,
    onChanged: () => {
      changed('accounts');
      changed('usage');
    },
  });

  return { accounts, usageSync };
}

/** The chat orchestrator: every turn (chat, agents, reviews, investigations) runs through it. */
export function wireOrchestrator(d: {
  core: Core;
  /** The brain needs the jobs queue, made after the orchestrator; turns reach it through this ref. */
  brainRef: Ref<Brain>;
  tools: ToolRegistry;
  mcpBridge: McpBridge;
  skills: SkillsService;
  notifier: NotificationCenter;
  usageSync: UsageSync;
}): Orchestrator {
  const { repos, registry, userDataDir, secrets, push, tracker, changed } = d.core;
  const { brainRef, tools, mcpBridge, skills, notifier, usageSync } = d;

  const orchestrator = new Orchestrator({
    repos,
    registry,
    retrieve: (query, signal) => brainRef.current?.search.retrieve(query, { signal }).catch(() => null) ?? Promise.resolve(null),
    tools: { registry: tools, bridge: mcpBridge },
    skills,
    userDataDir,
    secrets,
    notifier,
    emit: (turnId, conversationId, messageId, event) => push.chatEvent(turnId, conversationId, messageId, event),
    tracker,
    onTurnFinished: (message) => {
      if (message.accountId) usageSync.afterTurn(message.accountId);
      changed('usage');
      changed('accounts');
      changed('conversations');
    },
  });

  return orchestrator;
}

/** The model catalog (refreshed on a schedule started in index.ts once everything is up). */
export function wireModelCatalog(d: { core: Core; notifier: NotificationCenter }): ModelCatalog {
  const { repos, db, registry, secrets, tracker, changed } = d.core;
  const { notifier } = d;

  const catalog = new ModelCatalog({ repos, db, registry, secrets, notifier, tracker, onChanged: () => changed('models') });

  return catalog;
}
