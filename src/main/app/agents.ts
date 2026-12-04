import type { EventBus } from '../agents/events';
import { AgentRunner } from '../agents/runner';
import { AgentScheduler, seedAgents, seedOnCallAgent } from '../agents/scheduler';
import type { Orchestrator } from '../chat/orchestrator';
import type { PrReviewer } from '../github/reviews';
import type { Inbox } from '../inbox/inbox';
import type { Jobs } from '../jobs/jobs';
import type { Investigator } from '../oncall/investigator';
import type { Core, Ref } from './context';

/** Marks runs the last session left running, and makes sure the built-in agents exist. */
export function seedBuiltinAgents(d: { core: Core }): void {
  const { repos } = d.core;

  repos.agentRuns.recoverInterrupted();
  seedAgents(repos);
  seedOnCallAgent(repos);
}

/** The agent runner and the scheduler that triggers it (cron and bus events); started here. */
export function wireAgents(d: {
  core: Core;
  bus: EventBus;
  orchestrator: Orchestrator;
  jobs: Jobs;
  inbox: Inbox;
  reviewer: PrReviewer;
  /** On-call is wired after agents; the investigate-alerts agent reaches the investigator through this. */
  investigatorRef: Ref<Investigator>;
}) {
  const { repos, tracker, push } = d.core;
  const { bus, orchestrator, jobs, inbox, reviewer, investigatorRef } = d;

  const agentsChanged = () => {
    push.send('agents:changed', undefined);
    inbox.changed();
  };
  const agentRunner = new AgentRunner({
    repos,
    orchestrator,
    jobs,
    tracker,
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
