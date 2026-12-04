import { isInboxKind } from '@shared/inboxTiers';
import type { githubRequests } from '@shared/ipc/github';
import { readGitHubSettings, resolveTeamMembers } from '../../github/monitor';
import type { AreaHandlers, HandlerDeps } from './deps';

export function githubHandlers(d: HandlerDeps) {
  const { repos } = d;

  return {
    'github:myTeams': () => d.gh.myTeams(),
    'github:teamMembers': (r) => resolveTeamMembers(repos, d.gh, readGitHubSettings(repos).teams, r?.refresh ?? false),
    'github:status': () => d.github.status(),
    'github:getSettings': () => readGitHubSettings(repos),
    'github:setSettings': (r) => {
      const map = { teammates: 'github_teammates', teams: 'github_teams', owners: 'github_owners', starred: 'github_starred' } as const;
      for (const k of ['teammates', 'teams', 'owners', 'starred'] as const) {
        if (r[k]) repos.settings.set(map[k], JSON.stringify([...new Set(r[k].map((x) => x.trim()).filter(Boolean))]));
      }
      if (r.pollMinutes !== undefined) repos.settings.set('github_poll_minutes', String(r.pollMinutes));
      if (r.maxDiffChars !== undefined) repos.settings.set('github_max_diff_chars', String(r.maxDiffChars));
      if (r.inlineDiffChars !== undefined) repos.settings.set('github_inline_diff_chars', String(r.inlineDiffChars));
      if (r.followUp !== undefined) {
        repos.settings.set('github_followup_enabled', r.followUp.enabled ? '1' : '0');
        repos.settings.set('github_followup_quiet_minutes', String(r.followUp.quietMinutes));
        repos.settings.set('github_followup_daily_cap', String(r.followUp.dailyCap));
        repos.settings.set('github_followup_rereview_lines', String(r.followUp.reReviewLines));
      }
      if (r.reviewMode !== undefined) repos.settings.set('github_review_mode', r.reviewMode);
      if (r.reviewEffort !== undefined) repos.settings.set('github_review_effort', r.reviewEffort);
      if (r.reviewRelated !== undefined) repos.settings.set('github_review_related', r.reviewRelated ? '1' : '0');
      if (r.autoTeammates !== undefined) repos.settings.set('github_auto_teammates', r.autoTeammates ? '1' : '0');
      if (r.includeBots !== undefined) repos.settings.set('github_include_bots', r.includeBots ? '1' : '0');
      if (r.inboxTiers) {
        const cur = readGitHubSettings(repos).inboxTiers;
        const next = { ...cur, ...Object.fromEntries(Object.entries(r.inboxTiers).filter(([k]) => isInboxKind(k))) };
        repos.settings.set('github_inbox_tiers', JSON.stringify(next));
      }
      if (r.starredAttention !== undefined) repos.settings.set('github_starred_attention', r.starredAttention ? '1' : '0');
      if (r.localRepos) repos.codeRepos.setLocalPaths(r.localRepos);
      d.rescheduleGitHub();
      return readGitHubSettings(repos);
    },
  } satisfies AreaHandlers<typeof githubRequests>;
}
