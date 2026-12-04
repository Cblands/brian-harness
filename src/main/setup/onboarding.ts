import type { Account } from '@shared/types';
import {
  ONBOARDING_STEP_IDS,
  bannerOf,
  parseOnboarding,
  type OnboardingConnected,
  type OnboardingMetrics,
  type OnboardingState,
  type OnboardingStepId,
  type OnboardingView,
  type StepOutcome,
} from '@shared/onboarding';
import type { Repos } from '../db/repos/index';
import type { Tracker } from '../metrics/metrics';

const KEY = 'onboarding_json';

export interface ModelTestResult {
  account: string;
  model: string;
  text: string;
  costUsd: number;
}

export interface OnboardingDeps {
  repos: Repos;
  tracker: Pick<Tracker, 'track'>;
  /** No start choice made and no accounts (the old first-run gate). */
  firstRunPending(): boolean;
  /** What each step is already set up with. */
  connected(): Promise<OnboardingConnected> | OnboardingConnected;
  /** Test builds can keep the wizard from opening by itself (BRIAN_ONBOARDING=skip). */
  autoOpenDisabled?: boolean;
  /** One turn on exactly this account and model (CheapModel.completeOn). */
  complete?(
    account: Account,
    modelId: string | null,
    input: { system: string; prompt: string },
  ): Promise<{ text: string; costUsd: number; servedModel: string | null }>;
  now?(): number;
}

/**
 * The onboarding wizard's state in `settings.onboarding_json`: the step to
 * resume at, what was done or skipped, and when it finished. Writes nothing else except
 * `first_run_choice` on finishing, so autonomy levels are never touched here.
 */
export class Onboarding {
  constructor(private readonly deps: OnboardingDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  state(): OnboardingState | null {
    return parseOnboarding(this.deps.repos.settings.get(KEY));
  }

  private save(s: OnboardingState): OnboardingState {
    this.deps.repos.settings.set(KEY, JSON.stringify(s));
    return s;
  }

  private ensure(): OnboardingState {
    return this.state() ?? { startedAt: this.now(), step: 'welcome', done: {}, finishedAt: null };
  }

  async view(): Promise<OnboardingView> {
    const state = this.state();
    const autoOpen = !this.deps.autoOpenDisabled && (state ? !state.finishedAt : this.deps.firstRunPending());
    return { state, autoOpen, banner: bannerOf(state), connected: await this.deps.connected() };
  }

  /** Back, a click in the step list, or the first page shown: remembers where to resume. */
  goto(step: OnboardingStepId): OnboardingState {
    return this.save({ ...this.ensure(), step });
  }

  /** Continue or Skip for now on `from`, then show `to`. */
  advance(from: OnboardingStepId, outcome: StepOutcome, to: OnboardingStepId): OnboardingState {
    const s = this.ensure();
    this.deps.tracker.track('onboarding_step', { meta: { step: from, outcome } });
    return this.save({ ...s, step: to, done: { ...s.done, [from]: outcome } });
  }

  /** A connection test's outcome (Metrics: onboarding_step with test_ok / test_failed). */
  trackTest(step: OnboardingStepId, ok: boolean, detail?: string): void {
    this.deps.tracker.track('onboarding_step', {
      meta: { step, outcome: ok ? 'test_ok' : 'test_failed', ...(detail ? { detail: detail.slice(0, 200) } : {}) },
    });
  }

  /** Finish setup (any step, or the Done page). Records the start choice if the start step was skipped. */
  async finish(): Promise<OnboardingState> {
    const s = this.ensure();
    if (!this.deps.repos.settings.get('first_run_choice')) this.deps.repos.settings.set('first_run_choice', 'observe');
    const done = { ...s.done, done: 'done' as const };
    const finishedAt = this.now();
    if (!s.finishedAt) {
      const connected = Object.keys(await this.deps.connected());
      this.deps.tracker.track('onboarding_finished', {
        meta: { connected, elapsedMs: finishedAt - s.startedAt, skipped: ONBOARDING_STEP_IDS.filter((id) => done[id] === 'skipped') },
      });
    }
    return this.save({ ...s, step: 'done', done, finishedAt: s.finishedAt ?? finishedAt });
  }

  /** Settings › General › Run setup again: back to step 1 with everything kept (values prefilled). */
  restart(): OnboardingState {
    return this.save({ ...this.ensure(), step: 'welcome' });
  }

  /** The model step's Test: one cheap turn on the account, reporting model, account and cost. */
  async testModel(account: Account, modelId: string | null): Promise<ModelTestResult> {
    if (!this.deps.complete) throw new Error('Model tests are not available');
    try {
      const r = await this.deps.complete(account, modelId, { system: 'You are a connection test. Answer with exactly one word.', prompt: 'Reply with OK' });
      this.trackTest('model', true);
      return { account: account.label, model: r.servedModel ?? modelId ?? 'the default model', text: r.text, costUsd: r.costUsd };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.trackTest('model', false, msg);
      throw e;
    }
  }
}

/**
 * The model a connection test runs on: the cheap tier when it's on this provider; Haiku for a Claude
 * account; the CLI's default for Codex; otherwise the provider's cheapest priced enabled model.
 */
export function testModelFor(repos: Repos, account: Account): string | null {
  const cheapProvider = repos.settings.get('cheap_provider_id');
  const cheapModel = repos.settings.get('cheap_model_id');
  if (cheapModel && cheapProvider === account.provider) return cheapModel;
  const models = repos.models.list(account.provider).filter((m) => m.enabled);
  if (account.family === 'anthropic' && models.some((m) => m.id === 'claude-haiku-4-5')) return 'claude-haiku-4-5';
  if (account.kind === 'cli') return null;
  const priced = models.filter((m) => m.inPrice !== null).sort((a, b) => a.inPrice! - b.inPrice!);
  return priced[0]?.id ?? models[0]?.id ?? null;
}

/** What each step is set up with, in a few words (the wizard's "Connected" chips and the Done checklist). */
export function connectedSummary(input: {
  repos: Repos;
  ghLogin: string | null;
  oncall: { connected: boolean; system: string; awsEnvs: number; newRelicKey: boolean };
  quietHours: { enabled: boolean; start: string; end: string };
}): OnboardingConnected {
  const { repos } = input;
  const out: OnboardingConnected = {};
  const choice = repos.settings.get('first_run_choice');
  if (choice) out.start = choice === 'import' ? 'Imported a config' : choice === 'existing_install' ? 'Set up before' : 'Everything in Observe';
  const accounts = repos.accounts.list().filter((a) => a.enabled);
  if (accounts.length)
    out.model =
      accounts
        .map((a) => a.label)
        .slice(0, 3)
        .join(', ') + (accounts.length > 3 ? ` +${accounts.length - 3}` : '');
  const perProvider = new Map<string, number>();
  for (const a of accounts) perProvider.set(a.provider, (perProvider.get(a.provider) ?? 0) + 1);
  const multi = [...perProvider].filter(([, n]) => n > 1);
  if (multi.length) out.failover = multi.map(([p, n]) => `${n} ${repos.providers.get(p)?.label ?? p} accounts`).join(', ');
  if (input.ghLogin) out.github = `@${input.ghLogin}`;
  if (input.oncall.connected) out.oncall = input.oncall.system;
  const logs = [
    input.oncall.awsEnvs ? `${input.oncall.awsEnvs} AWS environment${input.oncall.awsEnvs === 1 ? '' : 's'}` : '',
    input.oncall.newRelicKey ? 'New Relic' : '',
  ].filter(Boolean);
  if (logs.length) out.logs = logs.join(', ');
  const raised = repos.autonomy.list().filter((t) => t.autonomy !== 'observe').length;
  if (raised) out.autonomy = `${raised} kind${raised === 1 ? '' : 's'} raised`;
  if (input.quietHours.enabled) out.notify = `Quiet ${input.quietHours.start}–${input.quietHours.end}`;
  return out;
}

/** Metrics › Inbox's Onboarding tile: per step done / skipped / tests, and how long setups took. */
export function onboardingMetrics(db: { prepare(sql: string): { all(...a: unknown[]): unknown[] } }): OnboardingMetrics {
  const rows = db.prepare("SELECT kind, meta_json FROM app_events WHERE kind IN ('onboarding_step', 'onboarding_finished') ORDER BY created_at").all() as {
    kind: string;
    meta_json: string | null;
  }[];
  const steps = new Map<string, OnboardingMetrics['steps'][number]>();
  const elapsed: number[] = [];
  let started = 0;
  let finished = 0;
  for (const r of rows) {
    let meta: { step?: string; outcome?: string; elapsedMs?: number } = {};
    try {
      meta = JSON.parse(r.meta_json ?? '{}') as typeof meta;
    } catch {
      /* skip */
    }
    if (r.kind === 'onboarding_finished') {
      finished++;
      if (typeof meta.elapsedMs === 'number') elapsed.push(meta.elapsedMs);
      continue;
    }
    if (!meta.step) continue;
    if (meta.step === 'welcome' && (meta.outcome === 'done' || meta.outcome === 'skipped')) started++;
    const s = steps.get(meta.step) ?? { step: meta.step, done: 0, skipped: 0, testOk: 0, testFailed: 0 };
    if (meta.outcome === 'done') s.done++;
    else if (meta.outcome === 'skipped') s.skipped++;
    else if (meta.outcome === 'test_ok') s.testOk++;
    else if (meta.outcome === 'test_failed') s.testFailed++;
    steps.set(meta.step, s);
  }
  elapsed.sort((a, b) => a - b);
  const order = (id: string) => (ONBOARDING_STEP_IDS as readonly string[]).indexOf(id);
  return {
    started,
    finished,
    medianElapsedMs: elapsed.length ? elapsed[Math.floor((elapsed.length - 1) / 2)]! : null,
    steps: [...steps.values()].sort((a, b) => order(a.step) - order(b.step)),
  };
}
