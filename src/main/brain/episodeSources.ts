import type { Agent, AgentRun } from '@shared/agents';
import type { Alert, Investigation } from '@shared/oncall';
import type { PipelineRun } from '@shared/pipelines';
import type { PrRow } from '@shared/types';
import type { Repos } from '../db/repos/index';
import type { Episode } from './episodes';

/** Built-in brain agents (consolidation, briefs) don't write episodes about themselves. */
export const BRAIN_AGENT_SEED_PREFIX = 'brain-';

/** What a finished pipeline run is worth remembering from. */
export function episodeOfPipelineRun(repos: Repos, run: PipelineRun): Episode | null {
  const pr = repos.prs.get(run.prId);
  if (!pr) return null;
  const stages = repos.stageRuns
    .forRun(run.id)
    .filter((s) => s.summary || s.errorText)
    .map((s) => `- cycle ${s.cycle} ${s.stageKind}: ${s.status}${s.summary ? ` — ${s.summary}` : ''}${s.errorText ? ` — error: ${s.errorText}` : ''}`);
  return {
    scope: `repo:${pr.repo}`,
    sourceRef: pr.url,
    title: `Pipeline on ${pr.repo}#${pr.number}`,
    material: [
      `PR: ${pr.title}`,
      `Outcome: ${run.status}${run.summary ? ` — ${run.summary}` : ''}; ${run.cycle} fix cycle(s); cost $${run.costUsd.toFixed(2)}`,
      '',
      '### Stages',
      ...stages.slice(-25),
    ].join('\n'),
  };
}

export function episodeOfInvestigation(repos: Repos, inv: Investigation, alert: Alert): Episode | null {
  if (inv.status !== 'done' || !inv.runbookId) return null;
  const report = inv.noteId ? (repos.brainNotes.get(inv.noteId)?.body ?? '') : '';
  const cause = /## Likely cause\s*\n([\s\S]*?)(\n## |$)/.exec(report)?.[1]?.trim() ?? '';
  return {
    scope: `alert:${inv.runbookId}`,
    sourceRef: inv.noteId ? `note:${inv.noteId}` : `alert:${alert.id}`,
    title: `Investigation of "${alert.message.slice(0, 80)}"`,
    material: [
      `Alert: ${alert.priority} ${alert.message}${alert.source ? ` (source ${alert.source})` : ''}`,
      `Verdict: ${inv.verdict ?? '?'} (${inv.confidence ?? '?'}); cause: ${inv.cause ?? '?'}; first action: ${inv.firstAction ?? '?'}`,
      cause ? `\n### Likely cause (from the report)\n${cause.slice(0, 3000)}` : '',
    ].join('\n'),
  };
}

export function episodeOfThreadCheck(
  pr: PrRow,
  results: { thread: string; path: string | null; verdict: string; note: string | null; reply: string | null }[],
): Episode {
  return {
    scope: `repo:${pr.repo}`,
    sourceRef: pr.url,
    title: `Review follow-up on ${pr.repo}#${pr.number}`,
    material: [
      `PR: ${pr.title} by ${pr.authorLogin ?? '?'}`,
      '### Thread verdicts',
      ...results.map((r) => `- ${r.path ?? '(general)'}: ${r.verdict}${r.note ? ` — ${r.note}` : ''}`),
    ].join('\n'),
  };
}

export function episodeOfAgentRun(run: AgentRun, agent: Agent, reply: string | null): Episode | null {
  if (agent.seedKey?.startsWith(BRAIN_AGENT_SEED_PREFIX)) return null;
  // PR reviews and investigations are covered by their own episodes.
  if (agent.action !== 'turn') return null;
  return {
    scope: `agent:${agent.id}`,
    sourceRef: run.messageId ? `message:${run.messageId}` : `agent-run:${run.id}`,
    title: `Agent "${agent.name}" run`,
    material: [
      `Status: ${run.status}${run.summary ? ` — ${run.summary}` : ''}${run.errorText ? ` — error: ${run.errorText}` : ''}`,
      reply ? `\n### Its reply\n${reply.slice(0, 6000)}` : '',
    ].join('\n'),
  };
}
