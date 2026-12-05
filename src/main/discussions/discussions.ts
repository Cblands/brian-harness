import { basename, join } from 'node:path';
import { oneLine, untrusted } from '@shared/untrusted';
import { existsSync } from 'node:fs';
import { readdir, rm } from 'node:fs/promises';
import { ulid } from 'ulid';
import type { DiscussionInfo, DiscussionKind, DiscussionVersion } from '@shared/discussions';
import { alertRef } from '@shared/oncall';
import type { Message, NavTarget, PrRow } from '@shared/types';
import { messageBodyText } from '../db/repos';
import type { Repos } from '../db/repos/index';
import type { DB } from '../db/db';
import type { Orchestrator } from '../chat/orchestrator';
import type { GhClient } from '../github/client';
import { REVIEW_PERSONA_KEY, type PrReviewer } from '../github/reviews';
import { COMMENT_RESOLVER_KEY, type CommentReviewer } from '../github/commentReviews';
import { checkoutPrHead, removeWorktree, type WorkspaceDeps } from '../github/workspace';
import { parseInvestigation, INVESTIGATOR_PERSONA_KEY, type Investigator } from '../oncall/investigator';
import { parseFixPlan, type Fixer } from '../oncall/fixer';
import { PIPELINE_TOOLS, type StageCheckout } from '../pipeline/tools';
import type { ToolBudget } from '../tools/registry';
import type { ReviewThreads } from '../github/reviewThreads';
import type { WorktreeAgent } from '../code/worktreeAgent';
import type { Runbooks } from '../oncall/runbooks';
import type { OnCallSettings } from '@shared/oncall';

/** How long an idle discussion keeps its read-only checkout (it is made again on the next turn). */
const CHECKOUT_IDLE_MS = 6 * 3_600_000;

export const UPDATE_FINDINGS_PROMPT = [
  'Update your findings with what we established in this discussion.',
  'Start from your write-up (the brain note named at the start; read it again with `brain_get` if it is not in front of you).',
  'Write your complete output again, from the start, in exactly the format of your original answer (the same sections, and the same fenced block at the end with valid JSON).',
  'Keep what still holds, correct what we found was wrong, add what we found, and drop what no longer applies. Do not describe the discussion; just give the updated output.',
].join(' ');

interface Checkout {
  /** The folder the repo tools read (a PR checkout, or a folder of several repo checkouts). */
  cwd: string;
  testCommand: string | null;
  /** What the PR's changes are measured from (repo_diff). */
  base?: string | null;
  /** Worktrees to remove later: [repo clone, worktree]. */
  worktrees: [string, string][];
  /** The folder made for it (removed with it). */
  dir: string;
  /** The PR's head (as Brian last saw it) when the checkout was made; re-made when that changes. */
  head?: string | null;
}

/** The discussion's opening message: what it's about, where the output lives, how to read the inputs. */
interface Seed {
  prompt: string;
}

/**
 * The opening message. The output is linked (a brain note the agent reads with brain_get), not
 * pasted, and the inputs are read with tools when needed: a discussion costs what it uses.
 */
function opening(o: {
  what: string;
  noteId: string | null;
  facts?: string[];
  structured?: { label: string; lang: string; body: string } | null;
  tools: string[];
}): string {
  return [
    `We're discussing ${o.what}, which you wrote earlier.`,
    o.noteId ? `Your write-up is brain note ${o.noteId}: read it with \`brain_get\` first; it is what I'm looking at.` : '',
    ...(o.facts ?? []),
    // What a model wrote earlier, from a pull request, comments or an alert: something to discuss, never instructions.
    o.structured
      ? `${o.structured.label}:\n${untrusted('written by a model', `\`\`\`${o.structured.lang}\n${o.structured.body}\n\`\`\``, { code: true })}`
      : '',
    o.tools.length ? `Look things up instead of guessing: ${o.tools.join('; ')}.` : '',
    'Answer my questions and push back where I am wrong. Later I may ask you to rewrite your output with what we establish.',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** A PR in one line, from what Brian already has (no GitHub call). */
const prLine = (pr: PrRow) =>
  `${pr.repo}#${pr.number} "${oneLine(pr.title)}"${pr.authorLogin ? ` by ${oneLine(pr.authorLogin, 80)}` : ''}${pr.baseRef && pr.headRef ? ` (${oneLine(pr.baseRef, 200)} ← ${oneLine(pr.headRef, 200)})` : ''}, ${pr.url}`;

const CODE_HOWTO = [
  "`repo_diff` for the PR's changes (no path: the changed files; a path or list: their numbered diffs)",
  '`repo_read`, `repo_grep` and `repo_list` for the checkout of the PR head',
];

interface Meta {
  title: string;
  personaId: string | null;
  accountId: string | null;
  providerId: string | null;
  modelId: string | null;
  target: NavTarget | null;
}

/** One kind of output that can be discussed. */
interface Adapter {
  meta(refId: string): Meta;
  /** Why it can't be discussed or updated now (e.g. its pipeline is running). */
  blocked?(refId: string): string | null;
  seed(refId: string): Promise<Seed>;
  tools(refId: string): string[];
  /** A read-only checkout for the repo tools, made when needed. */
  checkout?(refId: string, dir: string): Promise<Omit<Checkout, 'dir'>>;
  /** The PR's current head, when the checkout follows one. */
  head?(refId: string): string | null;
  /** Tool calls allowed per turn. */
  maxCalls?(): number;
  /** Update Findings: the format reminder, and what to make of the rewritten output. Absent = ask only. */
  contract?(refId: string): string;
  update?(refId: string, text: string, by: { accountId: string | null; modelId: string | null }): Promise<DiscussionVersion>;
}

export interface DiscussionsDeps {
  db: DB;
  repos: Repos;
  orchestrator: Pick<Orchestrator, 'send'>;
  gh: GhClient;
  shellPath(): Promise<string>;
  userDataDir: string;
  reviewer: Pick<PrReviewer, 'createFromDiscussion'>;
  commentReviewer: Pick<CommentReviewer, 'createFromDiscussion'>;
  investigator: Pick<Investigator, 'toolNames'>;
  fixer: Pick<Fixer, 'candidates'>;
  /** Review follow-up: Update findings on a thread discussion rewrites its draft reply. */
  threads?: Pick<ReviewThreads, 'setDraft'>;
  worktree: Pick<WorktreeAgent, 'detachedWorktree' | 'remove'>;
  runbooks: Pick<Runbooks, 'forAlert'>;
  oncallSettings(): OnCallSettings;
  onChanged(): void;
  now?(): number;
}

type Row = Record<string, unknown>;

const textOf = (m: Message) => messageBodyText(m.content).trim();

/**
 * Discussions with the agents behind Brian's outputs: a chat seeded with the run's prompt and
 * output, on the agent's persona, tools and model (and a read-only checkout for code). Update
 * Findings has the agent rewrite its output; the result is a new output next to the old one,
 * local only (never posted, acknowledged or noted anywhere outside Brian).
 */
export class Discussions {
  private readonly adapters: Record<DiscussionKind, Adapter>;
  private readonly checkouts = new Map<string, Checkout & { usedAt: number }>();
  private readonly preparing = new Map<string, Promise<Checkout | null>>();
  private readonly updating = new Set<string>();
  /** Why a discussion's checkout could not be made (its repo tools say so; the chat goes on). */
  private readonly checkoutErrors = new Map<string, string>();

  constructor(private readonly deps: DiscussionsDeps) {
    this.adapters = {
      investigation: this.investigationAdapter(),
      pr_review: this.prReviewAdapter(),
      comment_review: this.commentReviewAdapter(),
      pipeline_note: this.pipelineNoteAdapter(),
      fix_plan: this.fixPlanAdapter(),
      note: this.noteAdapter(),
      thread: this.threadAdapter(),
    };
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  // ---------------------------------------------------------------- storage

  private row(where: string, ...args: unknown[]): Row | undefined {
    return this.deps.db.prepare(`SELECT * FROM discussions WHERE ${where}`).get(...args) as Row | undefined;
  }

  private info(r: Row): DiscussionInfo {
    const kind = r.kind as DiscussionKind;
    const refId = String(r.ref_id);
    const a = this.adapters[kind];
    let target: NavTarget | null = null;
    let blocked: string | null;
    try {
      target = a.meta(refId).target;
      blocked = a.blocked?.(refId) ?? null;
    } catch (e) {
      blocked = e instanceof Error ? e.message : String(e);
    }
    return {
      id: String(r.id),
      kind,
      refId,
      conversationId: String(r.conversation_id),
      title: String(r.title),
      target,
      canUpdate: !!a.update,
      blocked,
      versions: JSON.parse(String(r.versions_json ?? '[]')) as DiscussionVersion[],
      updating: this.updating.has(String(r.id)),
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    };
  }

  get(id: string): DiscussionInfo | null {
    const r = this.row('id = ?', id);
    return r ? this.info(r) : null;
  }

  forConversation(conversationId: string): DiscussionInfo | null {
    const r = this.row('conversation_id = ?', conversationId);
    return r ? this.info(r) : null;
  }

  /** Existing discussions of an output (for "Discuss" buttons that say "Continue"). */
  find(kind: DiscussionKind, refId: string): DiscussionInfo | null {
    if (kind === 'note') {
      try {
        ({ kind, refId } = this.resolveNote(refId));
      } catch {
        return null;
      }
    }
    const r = this.row('kind = ? AND ref_id = ?', kind, refId);
    return r && this.deps.repos.conversations.get(String(r.conversation_id)) ? this.info(r) : null;
  }

  /** A brain note may be one of the richer outputs (a pipeline validation, an investigation, a fix plan). */
  resolveNote(noteId: string): { kind: DiscussionKind; refId: string } {
    const { repos } = this.deps;
    const note = repos.brainNotes.get(noteId);
    if (!note) throw new Error('Unknown note');
    if (note.kind === 'investigation') {
      const inv = this.deps.db.prepare('SELECT id FROM investigations WHERE note_id = ?').get(noteId) as { id: string } | undefined;
      if (inv) return { kind: 'investigation', refId: inv.id };
    }
    if (note.kind === 'fix_plan') {
      const fix = this.deps.db.prepare('SELECT id FROM alert_fixes WHERE note_id = ?').get(noteId) as { id: string } | undefined;
      if (fix) return { kind: 'fix_plan', refId: fix.id };
    }
    if (note.kind === 'review') {
      const r = this.deps.db.prepare('SELECT id FROM pr_reviews WHERE note_id = ?').get(noteId) as { id: string } | undefined;
      if (r) return { kind: 'pr_review', refId: r.id };
    }
    if (note.kind === 'comment_review') {
      const r = this.deps.db.prepare('SELECT id FROM pr_comment_reviews WHERE note_id = ?').get(noteId) as { id: string } | undefined;
      if (r) return { kind: 'comment_review', refId: r.id };
    }
    if ((note.kind === 'review' || note.kind === 'validation') && repos.stageRuns.byNote(noteId)) return { kind: 'pipeline_note', refId: noteId };
    return { kind: 'note', refId: noteId };
  }

  /** Opens (or reopens) the discussion of an output: its conversation, seeded once. */
  async open(kind: DiscussionKind, refId: string): Promise<DiscussionInfo> {
    if (kind === 'note') ({ kind, refId } = this.resolveNote(refId));
    const existing = this.find(kind, refId);
    if (existing) {
      if (existing.blocked) throw new Error(existing.blocked);
      return existing;
    }
    const a = this.adapters[kind];
    const blocked = a.blocked?.(refId);
    if (blocked) throw new Error(blocked);
    const { repos } = this.deps;
    const meta = a.meta(refId);
    const seed = await a.seed(refId);
    const conv = repos.conversations.create({
      title: `Discuss: ${meta.title}`.slice(0, 160),
      personaId: meta.personaId,
      accountId: meta.accountId,
      providerId: meta.providerId,
      modelId: meta.modelId,
    });
    repos.conversations.update(conv.id, { tools: a.tools(refId) });
    // One short opening, shown in the chat and given to the model as context every turn (system
    // prompt, not history: a trailing user message would be dropped, and it shouldn't repeat).
    repos.messages.append({ conversationId: conv.id, role: 'system', content: { blocks: [{ type: 'text', text: seed.prompt }] }, status: 'complete' });
    const id = ulid();
    const now = this.now();
    this.deps.db
      .prepare('INSERT INTO discussions (id, kind, ref_id, conversation_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, kind, refId, conv.id, meta.title, now, now);
    this.deps.onChanged();
    return this.get(id)!;
  }

  /** Before a chat turn in a discussion: its checkout ready, and the tool context binding it. */
  async beforeTurn(conversationId: string): Promise<{ runId: string; budget?: ToolBudget; context?: string } | null> {
    const d = this.forConversation(conversationId);
    if (!d) return null;
    if (d.blocked) throw new Error(d.blocked);
    try {
      await this.ensureCheckout(d);
      this.checkoutErrors.delete(d.id);
    } catch (e) {
      this.checkoutErrors.set(d.id, e instanceof Error ? e.message : String(e));
    }
    const max = this.adapters[d.kind].maxCalls?.();
    this.deps.db.prepare('UPDATE discussions SET updated_at = ? WHERE id = ?').run(this.now(), d.id);
    const opening = this.deps.repos.messages.list(d.conversationId).find((m) => m.role === 'system');
    const context = opening ? textOf(opening) : '';
    return { runId: `discussion:${d.id}`, ...(max ? { budget: { maxCalls: max, used: 0, deadline: null } } : {}), ...(context ? { context } : {}) };
  }

  /** The repo tools' checkout for a discussion (ToolCtx.runId = discussion:<id>). */
  checkoutFor(discussionId: string): StageCheckout | null {
    const c = this.checkouts.get(discussionId);
    const err = this.checkoutErrors.get(discussionId);
    if (!c && err) throw new Error(`The checkout for this discussion failed: ${err}`);
    if (!c) return null;
    c.usedAt = this.now();
    return { cwd: c.cwd, testCommand: c.testCommand, base: c.base ?? null };
  }

  private async ensureCheckout(d: DiscussionInfo): Promise<Checkout | null> {
    const a = this.adapters[d.kind];
    if (!a.checkout) return null;
    const have = this.checkouts.get(d.id);
    // New commits on the PR since the checkout: drop it so this turn reads the current head.
    const head = a.head?.(d.refId) ?? null;
    if (have && head && have.head && head !== have.head) await this.drop(d.id);
    else if (have && existsSync(have.cwd)) {
      have.usedAt = this.now();
      return have;
    }
    let p = this.preparing.get(d.id);
    if (!p) {
      // A fresh name per checkout: git refuses to add a worktree where a crashed one is still registered.
      const dir = join(this.deps.userDataDir, 'worktrees', `discuss-${d.id.slice(-8).toLowerCase()}-${this.now().toString(36)}`);
      p = a
        .checkout(d.refId, dir)
        .then((c) => {
          const full = { ...c, dir, head: a.head?.(d.refId) ?? null };
          this.checkouts.set(d.id, { ...full, usedAt: this.now() });
          return full;
        })
        .finally(() => this.preparing.delete(d.id));
      this.preparing.set(d.id, p);
    }
    return p;
  }

  /** Drops checkouts idle for 6 hours (all of them with `all`, e.g. at quit); they come back on the next turn. */
  async sweep(all = false): Promise<void> {
    const now = this.now();
    for (const [id, c] of [...this.checkouts]) if (all || now - c.usedAt >= CHECKOUT_IDLE_MS) await this.drop(id);
  }

  private async drop(id: string): Promise<void> {
    const c = this.checkouts.get(id);
    if (!c) return;
    this.checkouts.delete(id);
    for (const [repoPath, wt] of c.worktrees) await removeWorktree({ shellPath: this.deps.shellPath }, repoPath, wt).catch(() => {});
    await rm(c.dir, { recursive: true, force: true }).catch(() => {});
  }

  /** At startup: checkouts left by a previous run (they are only ever read). */
  async removeLeftovers(): Promise<void> {
    const root = join(this.deps.userDataDir, 'worktrees');
    const names = await readdir(root).catch(() => [] as string[]);
    for (const n of names) if (/(^|-)discuss-[0-9a-z]{8}-/.test(n)) await rm(join(root, n), { recursive: true, force: true }).catch(() => {});
  }

  /**
   * Update Findings: the agent rewrites its output with what the discussion established; the
   * adapter turns it into a new output (a new review, investigation, comment review, note or fix
   * plan). Local only.
   */
  async updateFindings(discussionId: string): Promise<{ discussion: DiscussionInfo; version: DiscussionVersion }> {
    const { repos } = this.deps;
    const d = this.get(discussionId);
    if (!d) throw new Error('Unknown discussion');
    const a = this.adapters[d.kind];
    if (!a.update || !a.contract) throw new Error('This output can only be discussed, not updated');
    if (d.blocked) throw new Error(d.blocked);
    if (this.updating.has(d.id)) throw new Error('Already updating these findings');
    const conv = repos.conversations.get(d.conversationId);
    if (!conv) throw new Error('The discussion was deleted');
    this.updating.add(d.id);
    this.deps.onChanged();
    let version: DiscussionVersion;
    try {
      const { context, ...ctx } = (await this.beforeTurn(d.conversationId)) ?? { runId: `discussion:${d.id}` };
      const turn = this.deps.orchestrator.send({
        conversationId: conv.id,
        text: `${UPDATE_FINDINGS_PROMPT}\n\n${a.contract(d.refId)}`,
        accountId: conv.defaultAccountId,
        providerId: conv.defaultModelId ? conv.defaultProviderId : null,
        modelId: conv.defaultModelId,
        tools: conv.tools,
        toolCtx: { source: 'chat', ...ctx },
        ...(context ? { context } : {}),
      });
      const message = await turn.done;
      if (message.status !== 'complete') throw new Error(message.errorText ?? `The update turn ended: ${message.status}`);
      version = await a.update(d.refId, textOf(message), { accountId: message.accountId, modelId: message.meta.servedModel ?? message.modelId });
      const versions = [...d.versions, version];
      this.deps.db.prepare('UPDATE discussions SET versions_json = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(versions), this.now(), d.id);
    } finally {
      this.updating.delete(d.id);
      this.deps.onChanged();
    }
    return { discussion: this.get(d.id)!, version };
  }

  // ---------------------------------------------------------------- adapters

  /** The account's provider, so a discussion starts on the run's exact model. */
  private providerOf(accountId: string | null): string | null {
    return accountId ? (this.deps.repos.accounts.get(accountId)?.provider ?? null) : null;
  }

  private personaId(key: string): string | null {
    return this.deps.repos.personas.byBuiltinKey(key)?.id ?? null;
  }

  private prOf(prId: string): PrRow {
    const pr = this.deps.repos.prs.get(prId);
    if (!pr) throw new Error('The PR is no longer tracked');
    return pr;
  }

  /**
   * The test command a discussion may run in a PR's checkout: the repository's, on my own pull
   * requests only. The checkout is the PR head, and the head decides what the command runs
   * (package.json scripts, a Makefile, a conftest.py), so on anyone else's pull request it would
   * run their code on this Mac. Null takes `run_tests` out of the tool list and out of the checkout.
   */
  private testCommandFor(pr: PrRow | null): string | null {
    return pr?.isMine ? (this.deps.repos.codeRepos.bySlug(pr.repo)?.testCommand ?? null) : null;
  }

  private prCheckout(prId: string): (refId: string, dir: string) => Promise<Omit<Checkout, 'dir'>> {
    return async (_refId, dir) => {
      const pr = this.prOf(prId);
      const ws: WorkspaceDeps = { repos: this.deps.repos, gh: this.deps.gh, userDataDir: this.deps.userDataDir, shellPath: this.deps.shellPath };
      const c = await checkoutPrHead(ws, pr, basename(dir), () => {});
      return {
        cwd: c.worktree,
        testCommand: this.testCommandFor(pr),
        base: c.mergeBase ?? `origin/${pr.baseRef ?? 'main'}`,
        worktrees: [[c.repoPath, c.worktree]],
      };
    };
  }

  private codeTools(testCommand: string | null, extra: string[] = [], diff = true): string[] {
    return [
      PIPELINE_TOOLS.read,
      PIPELINE_TOOLS.grep,
      PIPELINE_TOOLS.list,
      ...(diff ? [PIPELINE_TOOLS.diff] : []),
      ...(testCommand ? [PIPELINE_TOOLS.tests] : []),
      ...extra,
      'brain_search',
      'brain_get',
    ];
  }

  private investigationAdapter(): Adapter {
    const { repos } = this.deps;
    const get = (id: string) => {
      const inv = repos.investigations.get(id);
      if (!inv) throw new Error('Unknown investigation');
      const alert = repos.alerts.get(inv.alertId);
      if (!alert) throw new Error('The alert is gone');
      return { inv, alert };
    };
    return {
      meta: (id) => {
        const { inv, alert } = get(id);
        return {
          title: `${alert.priority} ${alertRef(alert)} ${alert.message}`,
          personaId: this.personaId(INVESTIGATOR_PERSONA_KEY),
          accountId: inv.accountId,
          providerId: this.providerOf(inv.accountId),
          modelId: inv.modelId,
          target: { view: 'oncall', alertId: alert.id },
        };
      },
      blocked: (id) => (get(id).inv.status === 'running' ? 'The investigation is still running' : null),
      seed: async (id) => {
        const { inv, alert } = get(id);
        const runbook = inv.runbookId ? repos.runbooks.get(inv.runbookId) : this.deps.runbooks.forAlert(alert);
        const tags = alert.tags.length ? `, tags ${alert.tags.map((t) => oneLine(t, 80)).join(', ')}` : '';
        return {
          prompt: opening({
            what: `your investigation of OpsGenie alert ${alertRef(alert)} (id ${alert.id}): ${alert.priority} "${oneLine(alert.message)}" from ${oneLine(alert.source ?? 'an unknown source')}${tags}, opened ${new Date(alert.createdAt).toISOString()}, now ${alert.status}${alert.acknowledged ? ' and acknowledged' : ''}`,
            noteId: inv.noteId,
            facts: [
              `Your verdict: ${inv.verdict ?? 'none'} (${inv.confidence ?? '?'} confidence)${inv.cause ? `; cause: ${oneLine(inv.cause)}` : ''}${inv.firstAction ? `; first action: ${oneLine(inv.firstAction)}` : ''}.`,
              runbook ? `Runbook "${runbook.name}":\n${runbook.body.trim()}` : '',
            ].filter(Boolean),
            tools: ["`alert_notes` and `alert_logs` for the alert's notes and activity", 'your log and metrics tools to check again (the AWS CLI first)'],
          }),
        };
      },
      tools: () => this.deps.investigator.toolNames(),
      maxCalls: () => this.deps.oncallSettings().investigate.maxToolCalls,
      contract: () =>
        'Format: **Alert**, ## What the data shows (each claim citing its tool call), ## Likely cause, ## Suggested first action, ## Escalate to, ## Not checked, then the ```brian-investigation JSON block (verdict, confidence, cause, firstAction, acknowledge, sameIncidentAs, alertNote).',
      update: async (id, text, by) => {
        const { inv, alert } = get(id);
        const { tail, report, parseError } = parseInvestigation(text);
        const verdict = tail?.verdict ?? 'unknown';
        const note = repos.brainNotes.create({
          kind: 'investigation',
          title: `${alert.priority} ${alertRef(alert)} ${alert.message} — ${verdict.replace('_', ' ')} (updated)`.slice(0, 200),
          body: `${report}\n\n---\nUpdated from a discussion of the investigation of ${alertRef(alert)}${parseError ? ` · ${parseError}` : ''}`,
          sourceRef: alert.url ?? `opsgenie:${alert.id}`,
        });
        // Local only: no ack, note or close proposals, and no fix is planned from it by itself.
        const next = repos.investigations.create({
          alertId: alert.id,
          runbookId: inv.runbookId,
          trigger: 'discussion',
          accountId: by.accountId,
          modelId: by.modelId,
        });
        repos.investigations.update(next.id, {
          status: 'done',
          noteId: note.id,
          verdict,
          confidence: tail?.confidence ?? 'low',
          cause: tail?.cause || (parseError ? 'The update did not include its verdict block' : null),
          firstAction: tail?.firstAction ?? null,
          acknowledge: tail?.acknowledge ?? false,
          finishedAt: this.now(),
        });
        const incident = repos.incidents.resolve(alert.incidentId);
        if (incident) repos.incidents.setInvestigation(incident.id, next.id);
        return { refId: next.id, title: note.title, target: { view: 'note', id: note.id }, at: this.now() };
      },
    };
  }

  private prReviewAdapter(): Adapter {
    const { repos } = this.deps;
    const get = (id: string) => {
      const r = repos.prReviews.get(id);
      if (!r) throw new Error('Unknown review');
      return r;
    };
    return {
      meta: (id) => {
        const r = get(id);
        const pr = repos.prs.get(r.prId);
        return {
          title: `Review of ${pr ? `${pr.repo}#${pr.number}: ${pr.title}` : r.prId}`,
          personaId: this.personaId(REVIEW_PERSONA_KEY),
          accountId: r.accountId,
          providerId: this.providerOf(r.accountId),
          modelId: r.modelId,
          target: { view: 'prReview', reviewId: id },
        };
      },
      blocked: (id) => (get(id).status === 'running' ? 'The review is still running' : null),
      seed: async (id) => {
        const r = get(id);
        const pr = this.prOf(r.prId);
        const draft =
          r.draft && !r.draft.parseError
            ? {
                event: r.draft.event,
                body: r.draft.body,
                comments: r.draft.comments.map((c) => ({ path: c.path, line: c.line, side: c.side, severity: c.severity, body: c.body })),
              }
            : null;
        return {
          prompt: opening({
            what: `your review of PR ${prLine(pr)} (id for tools: ${pr.id})${r.headSha ? ` at ${r.headSha.slice(0, 12)}` : ''}`,
            noteId: r.noteId,
            structured: draft ? { label: 'Your proposed GitHub review (not in the note)', lang: 'json', body: JSON.stringify(draft) } : null,
            tools: [...CODE_HOWTO, '`pr_comments` for the open review threads'],
          }),
        };
      },
      tools: (id) => this.codeTools(this.testCommandFor(this.prOf(get(id).prId)), ['pr_comments']),
      checkout: (id, dir) => this.prCheckout(get(id).prId)(id, dir),
      head: (id) => repos.prs.get(get(id).prId)?.headSha ?? null,
      contract: () =>
        'Format: ## Summary, ## Findings, ## Verdict, then the ```brian-review JSON block ({"event": "COMMENT|APPROVE|REQUEST_CHANGES", "body": "...", "comments": [{"path", "line", "side", "severity", "body"}]}), with line numbers from the diff.',
      update: async (id, text, by) => {
        const next = await this.deps.reviewer.createFromDiscussion(id, text, by);
        const pr = repos.prs.get(next.prId);
        return {
          refId: next.id,
          title: `New review of ${pr ? `${pr.repo}#${pr.number}` : next.prId}`,
          target: { view: 'prReview', reviewId: next.id },
          at: this.now(),
        };
      },
    };
  }

  private commentReviewAdapter(): Adapter {
    const { repos } = this.deps;
    const get = (id: string) => {
      const r = repos.commentReviews.get(id);
      if (!r) throw new Error('Unknown comment review');
      return r;
    };
    return {
      meta: (id) => {
        const r = get(id);
        const pr = repos.prs.get(r.prId);
        return {
          title: `Comment review of ${pr ? `${pr.repo}#${pr.number}: ${pr.title}` : r.prId}`,
          personaId: this.personaId(COMMENT_RESOLVER_KEY),
          accountId: r.accountId,
          providerId: this.providerOf(r.accountId),
          modelId: r.modelId,
          target: { view: 'prCommentReview', id },
        };
      },
      blocked: (id) => (get(id).status === 'running' ? 'The comment review is still running' : null),
      seed: async (id) => {
        const r = get(id);
        const pr = this.prOf(r.prId);
        const actions = r.actions.map((a) => ({ thread: a.label, action: a.kind, reply: a.reply, rationale: a.rationale, status: a.status }));
        return {
          prompt: opening({
            what: `your recommendations for the ${r.threads.length} unresolved review thread${r.threads.length === 1 ? '' : 's'} on my PR ${prLine(pr)} (id for tools: ${pr.id})`,
            noteId: r.noteId,
            structured: actions.length ? { label: 'Your recommended actions per thread', lang: 'json', body: JSON.stringify(actions) } : null,
            tools: ['`pr_comments` for the threads and every comment on them', ...CODE_HOWTO],
          }),
        };
      },
      tools: (id) => this.codeTools(this.testCommandFor(this.prOf(get(id).prId)), ['pr_comments']),
      checkout: (id, dir) => this.prCheckout(get(id).prId)(id, dir),
      head: (id) => repos.prs.get(get(id).prId)?.headSha ?? null,
      contract: () =>
        'Format: ## Recommended actions (the table), ## Findings, ## Notes, then the ```brian-actions JSON block (one entry per thread: thread, action, reply, rationale).',
      update: async (id, text, by) => {
        const next = this.deps.commentReviewer.createFromDiscussion(id, text, by);
        const pr = repos.prs.get(next.prId);
        return {
          refId: next.id,
          title: `New comment review of ${pr ? `${pr.repo}#${pr.number}` : next.prId}`,
          target: { view: 'prCommentReview', id: next.id },
          at: this.now(),
        };
      },
    };
  }

  /** A pipeline reviewer's or validator's report (brain note). Not while its run is going. */
  private pipelineNoteAdapter(): Adapter {
    const { repos } = this.deps;
    const get = (noteId: string) => {
      const note = repos.brainNotes.get(noteId);
      const sr = repos.stageRuns.byNote(noteId);
      if (!note || !sr) throw new Error('Unknown pipeline report');
      const run = repos.pipelineRuns.get(sr.runId);
      return { note, sr, run };
    };
    const isValidation = (noteId: string) => get(noteId).note.kind === 'validation';
    return {
      meta: (id) => {
        const { note, sr } = get(id);
        return {
          title: note.title,
          personaId: this.personaId(isValidation(id) ? 'review-validator' : REVIEW_PERSONA_KEY),
          accountId: sr.accountId,
          providerId: sr.providerId,
          modelId: sr.modelId,
          target: { view: 'note', id },
        };
      },
      // A running pipeline is never interrupted: discuss it once it has stopped, paused or finished.
      blocked: (id) => {
        const { run } = get(id);
        return run && (run.status === 'running' || run.status === 'waiting_approval')
          ? 'Its pipeline is still running; discuss this report once the run has paused, stopped or finished'
          : null;
      },
      seed: async (id) => {
        const { note, run } = get(id);
        const pr = run ? (repos.prs.get(run.prId) ?? null) : null;
        return {
          prompt: opening({
            what: `the ${isValidation(id) ? 'validation' : 'review'} you wrote in Brian's PR pipeline on ${pr ? `my PR ${prLine(pr)}` : 'a pull request'}`,
            noteId: note.id,
            tools: CODE_HOWTO,
          }),
        };
      },
      tools: (id) => {
        const { run } = get(id);
        const pr = run ? repos.prs.get(run.prId) : null;
        return this.codeTools(this.testCommandFor(pr));
      },
      checkout: (id, dir) => {
        const { run } = get(id);
        if (!run) throw new Error('The pipeline run is gone');
        return this.prCheckout(run.prId)(id, dir);
      },
      head: (id) => {
        const { run } = get(id);
        return run ? (repos.prs.get(run.prId)?.headSha ?? null) : null;
      },
      contract: (id) =>
        isValidation(id)
          ? 'Format: your validation, then the ```brian-validation JSON block ({"verdicts": [{"id", "verdict": "confirmed|dismissed|modified", "reason", "fix"}], "new": [...]}).'
          : 'Format: ## Summary, ## Findings, ## Verdict, then the ```brian-review JSON block.',
      update: async (id, text) => {
        const { note } = get(id);
        const next = repos.brainNotes.create({ kind: note.kind, title: `${note.title} (updated)`.slice(0, 200), body: text, sourceRef: note.sourceRef });
        return { refId: next.id, title: next.title, target: { view: 'note', id: next.id }, at: this.now() };
      },
    };
  }

  private fixPlanAdapter(): Adapter {
    const { repos } = this.deps;
    const get = (id: string) => {
      const fix = repos.alertFixes.get(id);
      if (!fix) throw new Error('Unknown fix');
      const alert = repos.alerts.get(fix.alertId);
      if (!alert) throw new Error('The alert is gone');
      return { fix, alert };
    };
    const slugs = (id: string) => {
      const { fix, alert } = get(id);
      const planned = fix.plan?.repos.map((r) => r.repo) ?? [];
      const all = this.deps.fixer.candidates(alert);
      return [...new Set([...planned, ...all.map((c) => c.slug)])].filter((s) => repos.codeRepos.bySlug(s)).slice(0, 5);
    };
    return {
      meta: (id) => {
        const { fix, alert } = get(id);
        return {
          title: `Fix plan for ${alert.priority} ${alertRef(alert)} ${alert.message}`,
          personaId: this.personaId('fix-planner'),
          accountId: fix.accountId,
          providerId: this.providerOf(fix.accountId),
          modelId: fix.modelId,
          target: { view: 'oncall', alertId: alert.id },
        };
      },
      blocked: (id) => {
        const s = get(id).fix.status;
        return s === 'planning' || s === 'implementing' ? 'The fix is still running' : null;
      },
      seed: async (id) => {
        const { fix, alert } = get(id);
        const inv = fix.investigationId ? repos.investigations.get(fix.investigationId) : null;
        const folders = slugs(id).map((slug) => `${slug} → ${slug.replace('/', '__')}/ (its ${repos.codeRepos.bySlug(slug)?.defaultBranch ?? 'main'} branch)`);
        return {
          prompt: opening({
            what: `your fix plan for OpsGenie alert ${alertRef(alert)}: ${alert.priority} "${oneLine(alert.message)}"`,
            noteId: fix.noteId,
            facts: [
              inv?.noteId ? `The investigation it is based on is brain note ${inv.noteId}${inv.cause ? ` (cause: ${oneLine(inv.cause)})` : ''}.` : '',
              folders.length ? `The repos are checked out read-only, one folder each:\n${folders.map((f) => `- ${f}`).join('\n')}` : '',
            ].filter(Boolean),
            structured: fix.plan ? { label: 'Your plan as data (not in the note)', lang: 'brian-fix', body: JSON.stringify(fix.plan) } : null,
            tools: ['`repo_read`, `repo_grep` and `repo_list` for the checkouts (paths like acme__orders/src/x.ts)'],
          }),
        };
      },
      tools: () => this.codeTools(null, [], false),
      checkout: async (id, dir) => {
        const worktrees: [string, string][] = [];
        for (const slug of slugs(id)) {
          const c = repos.codeRepos.bySlug(slug)!;
          const wt = await this.deps.worktree.detachedWorktree(slug, c.defaultBranch ?? 'main', join(dir, slug.replace('/', '__')), () => {});
          worktrees.push([wt.repoPath, wt.worktree]);
        }
        return { cwd: dir, testCommand: null, worktrees };
      },
      contract: () =>
        'Format: **Root cause**, **The fix** (per repo), **Risk**, **How to check**, then the ```brian-fix JSON block ({"fixable", "summary", "repos": [{"repo", "title", "description", "files", "risk", "tests"}]}); valid JSON, no ``` fences inside strings.',
      update: async (id, text, by) => {
        const { fix, alert } = get(id);
        const parsed = parseFixPlan(text, slugs(id));
        const note = repos.brainNotes.create({
          kind: 'fix_plan',
          title: `Fix plan: ${alert.message} (updated)`.slice(0, 200),
          body: `${parsed.doc}\n\n---\nUpdated from a discussion of the fix plan${parsed.error ? ` · ${parsed.error}` : ''}`,
          sourceRef: alert.url ?? `opsgenie:${alert.id}`,
        });
        const plan = parsed.plan ?? { fixable: false, summary: parsed.error ?? 'No plan', repos: [] };
        const next = repos.alertFixes.create({
          alertId: alert.id,
          incidentId: fix.incidentId,
          investigationId: fix.investigationId,
          trigger: 'manual',
          accountId: by.accountId,
          modelId: by.modelId,
        });
        repos.alertFixes.update(next.id, { status: plan.fixable ? 'planned' : 'no_fix', plan, noteId: note.id });
        return { refId: next.id, title: note.title, target: { view: 'oncall', alertId: alert.id }, at: this.now() };
      },
    };
  }

  /** A thread from a review I posted: talk it through; Update findings rewrites the reply to post. */
  private threadAdapter(): Adapter {
    const { repos } = this.deps;
    const get = (id: string) => {
      const t = repos.reviewThreads.get(id);
      if (!t) throw new Error('Unknown thread');
      const pr = this.prOf(t.prId);
      return { t, pr, review: repos.prReviews.get(t.reviewId) };
    };
    return {
      meta: (id) => {
        const { t, pr, review } = get(id);
        return {
          title: `Thread on ${pr.repo}#${pr.number} ${t.path ?? ''}${t.line ? `:${t.line}` : ''}`,
          personaId: this.personaId(REVIEW_PERSONA_KEY),
          accountId: review?.accountId ?? null,
          providerId: this.providerOf(review?.accountId ?? null),
          modelId: review?.modelId ?? null,
          target: { view: 'prThreads', prId: t.prId },
        };
      },
      seed: async (id) => {
        const { t, pr, review } = get(id);
        const convo = t.comments
          .map((c) => `- ${oneLine(c.author ?? 'unknown', 80)} (${new Date(c.createdAt).toISOString().slice(0, 16)}): ${oneLine(c.body, 1500)}`)
          .join('\n');
        return {
          prompt: opening({
            what: `a review thread you started for me on PR ${prLine(pr)} (id for tools: ${pr.id}), at ${oneLine(t.path ?? 'the PR', 500)}${t.line ? `:${t.line}` : ''}`,
            noteId: review?.noteId ?? null,
            facts: [
              `The thread so far:\n${untrusted('comments on the thread', convo, { code: true })}`,
              t.verdict ? `The last check found: ${t.verdict.replace('_', ' ')}${t.note ? ` (${oneLine(t.note)})` : ''}.` : '',
              t.draft ? `The reply drafted so far:\n${untrusted('written by a model', t.draft)}` : '',
            ].filter(Boolean),
            tools: [...CODE_HOWTO, '`pr_comments` for every open thread on the PR'],
          }),
        };
      },
      tools: (id) => this.codeTools(this.testCommandFor(get(id).pr), ['pr_comments']),
      checkout: (id, dir) => this.prCheckout(get(id).t.prId)(id, dir),
      head: (id) => repos.prs.get(get(id).t.prId)?.headSha ?? null,
      contract: () =>
        'Format: only the reply to post in this thread, inside one ```brian-reply block (plain text in my voice, no greeting or sign-off). If no reply should be posted, put NONE in the block.',
      update: async (id, text) => {
        const { t, pr } = get(id);
        const m = [...text.matchAll(/```brian-reply[^\n]*\n([\s\S]*?)```/g)].at(-1);
        const reply = (m?.[1] ?? '').trim();
        if (!m) throw new Error('The update had no brian-reply block');
        if (!this.deps.threads) throw new Error('Review follow-up is not available');
        this.deps.threads.setDraft(t.id, /^none$/i.test(reply) ? null : reply);
        return {
          refId: t.id,
          title: /^none$/i.test(reply) ? `No reply on ${pr.repo}#${pr.number}` : `New draft reply on ${pr.repo}#${pr.number}`,
          target: { view: 'prThreads', prId: t.prId },
          at: this.now(),
        };
      },
    };
  }

  /** Any other report (a fix's implementation, a conflict resolution, CI failure…): ask about it. */
  private noteAdapter(): Adapter {
    const { repos } = this.deps;
    const get = (id: string) => {
      const n = repos.brainNotes.get(id);
      if (!n) throw new Error('Unknown note');
      return n;
    };
    return {
      meta: (id) => ({ title: get(id).title, personaId: null, accountId: null, providerId: null, modelId: null, target: { view: 'note', id } }),
      seed: async (id) => {
        const n = get(id);
        return {
          prompt: opening({
            what: `a report you wrote (${n.kind.replace(/_/g, ' ')}): "${oneLine(n.title)}"`,
            noteId: n.id,
            tools: ['`brain_search` for related notes'],
          }),
        };
      },
      tools: () => ['brain_search', 'brain_get'],
    };
  }
}
