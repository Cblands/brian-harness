import type { EventBus } from '../agents/events';
import { AgentRunner } from '../agents/runner';
import { AgentScheduler, seedAgents, seedOnCallAgent } from '../agents/scheduler';
import { seedBrainAgents } from '../brain/agents';
import type { Briefs } from '../brain/briefs';
import type { Consolidator } from '../brain/consolidation';
import type { Episodes } from '../brain/episodes';
import { episodeOfAgentRun } from '../brain/episodeSources';
import type { Orchestrator } from '../chat/orchestrator';
import type { PrReviewer } from '../github/reviews';
import type { Inbox } from '../inbox/inbox';
import type { Jobs } from '../jobs/jobs';
import type { Investigator } from '../oncall/investigator';
import type { Core, Ref } from './context';

/** Marks runs the last session left running, and makes sure the built-in agents exist. */
export function seedBuiltinAgents(d: { core: Core; brainBackground: boolean }): void {
  const { repos } = d.core;
  const { brainBackground } = d;

  repos.agentRuns.recoverInterrupted();
  seedAgents(repos);
  seedOnCallAgent(repos);
  seedBrainAgents(repos, { briefsEnabled: brainBackground });
}

/** The agent runner and the scheduler that triggers it (cron and bus events); started here. */
export function wireAgents(d: {
  core: Core;
  bus: EventBus;
  orchestrator: Orchestrator;
  jobs: Jobs;
  inbox: Inbox;
  episodes: Episodes;
  briefs: Briefs;
  consolidator: Consolidator;
  reviewer: PrReviewer;
  /** On-call is wired after agents; the investigate-alerts agent reaches the investigator through this. */
  investigatorRef: Ref<Investigator>;
}) {
  const { repos, tracker, push } = d.core;
  const { bus, orchestrator, jobs, inbox, episodes, briefs, consolidator, reviewer, investigatorRef } = d;

  const agentsChanged = () => {
    push.send('agents:changed', undefined);
    inbox.changed();
  };
  const agentRunner = new AgentRunner({
    repos,
    orchestrator,
    jobs,
    tracker,
    onFinished: (run, agent, reply) => {
      const ep = episodeOfAgentRun(run, agent, reply);
      if (ep) episodes.capture(ep);
    },
    briefs,
    consolidate: async ({ runId, signal, log }) => {
      const r = await consolidator.run({ runId, signal, log });
      push.send('brain:changed', undefined);
      return {
        summary: `Merged ${r.merged}, deleted ${r.deleted}, ${r.suggestions} profile suggestion(s) across ${r.scopes} scope(s) · $${r.costUsd.toFixed(3)}${r.stoppedByBudget ? ' (budget reached)' : ''}${r.errors.length ? ` · ${r.errors.length} failed` : ''}`,
        // New profile suggestions wait for the user in Brain › Suggestions (the run's Inbox row points there).
        needsAttention: r.suggestions > 0,
      };
    },
    startPrReview: (prId, choice) => reviewer.start(prId, choice),
    startInvestigation: (alertId, choice) => {
      if (!investigatorRef.current) throw new Error('Investigations are not available yet');
      return investigatorRef.current.start(alertId, { trigger: 'agent', ...choice });
    },
    onChanged: agentsChanged,
  });
  const agentScheduler = new AgentScheduler({ repos, runner: agentRunner, bus, onChanged: agentsChanged });
  agentScheduler.start();

  return { agentRunner, agentScheduler, agentsChanged };
}

export type AgentsWiring = ReturnType<typeof wireAgents>;
