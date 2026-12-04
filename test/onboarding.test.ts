import { describe, expect, it } from 'vitest';
import { ONBOARDING_STEPS, ONBOARDING_STEP_IDS, bannerOf, nextStep, parseOnboarding, prevStep, type OnboardingState } from '../src/shared/onboarding';
import { Onboarding, connectedSummary, onboardingMetrics, testModelFor } from '../src/main/setup/onboarding';
import { testDb } from './helpers/db';

function setup(opts: { autoOpenDisabled?: boolean; complete?: ConstructorParameters<typeof Onboarding>[0]['complete'] } = {}) {
  const { db, repos, tracker } = testDb();
  let now = 1_000_000;
  const ob = new Onboarding({
    repos,
    tracker,
    firstRunPending: () => !repos.settings.get('first_run_choice') && repos.accounts.list().length === 0,
    connected: () => (repos.accounts.list().length ? { model: 'x' } : {}),
    now: () => (now += 1000),
    ...opts,
  });
  const events = (kind: string) =>
    (db.prepare('SELECT meta_json FROM app_events WHERE kind = ? ORDER BY rowid').all(kind) as { meta_json: string }[]).map((r) => JSON.parse(r.meta_json));
  return { db, repos, ob, events };
}

const state = (done: OnboardingState['done'], finishedAt: number | null): OnboardingState => ({ startedAt: 1, step: 'done', done, finishedAt });

describe('onboarding wizard state', () => {
  it('keeps the id tuple in step with the step list, ten steps in order', () => {
    expect(ONBOARDING_STEPS.map((s) => s.id)).toEqual([...ONBOARDING_STEP_IDS]);
    expect(ONBOARDING_STEP_IDS).toHaveLength(10);
    expect(nextStep('welcome')).toBe('start');
    expect(nextStep('done')).toBe('done');
    expect(prevStep('welcome')).toBe('welcome');
  });

  it('treats malformed stored state as never started and drops unknown keys', () => {
    expect(parseOnboarding(null)).toBeNull();
    expect(parseOnboarding('{not json')).toBeNull();
    expect(parseOnboarding(JSON.stringify({ startedAt: 1, step: 'nope' }))).toBeNull();
    expect(parseOnboarding(JSON.stringify({ startedAt: 1, step: 'github', done: { github: 'done', bogus: 'done', model: 'maybe' } }))).toEqual({
      startedAt: 1,
      step: 'github',
      done: { github: 'done' },
      finishedAt: null,
    });
  });

  it('shows the banner while unfinished, or finished with every step skipped; never for installs that never started', () => {
    expect(bannerOf(null).show).toBe(false);
    expect(bannerOf(state({ welcome: 'done', model: 'done' }, null))).toEqual({ show: true, done: 2, total: 10 });
    expect(bannerOf(state({ model: 'done', github: 'skipped', done: 'done' }, 5)).show).toBe(false);
    const allSkipped = Object.fromEntries(ONBOARDING_STEP_IDS.map((id) => [id, 'skipped'])) as OnboardingState['done'];
    expect(bannerOf(state({ ...allSkipped, done: 'done' }, 5)).show).toBe(true);
  });

  it('opens by itself on a first run, resumes an unfinished setup, and stops after Finish', async () => {
    const { ob, repos } = setup();
    expect((await ob.view()).autoOpen).toBe(true);
    ob.goto('welcome');
    ob.advance('welcome', 'done', 'start');
    // The start step's Observe choice ends the old first-run gate; the wizard still resumes.
    repos.settings.set('first_run_choice', 'observe');
    ob.advance('start', 'done', 'model');
    ob.goto('github');
    const v = await ob.view();
    expect(v.autoOpen).toBe(true);
    expect(v.state?.step).toBe('github');
    await ob.finish();
    expect((await ob.view()).autoOpen).toBe(false);
  });

  it('does not open for upgraded installs (choice made, never started) or when a test build disables it', async () => {
    const a = setup();
    a.repos.settings.set('first_run_choice', 'existing_install');
    expect((await a.ob.view()).autoOpen).toBe(false);
    expect((await a.ob.view()).banner.show).toBe(false);
    const b = setup({ autoOpenDisabled: true });
    expect((await b.ob.view()).autoOpen).toBe(false);
  });

  it('records each step outcome as a metric and finish once, with what is connected and how long it took', async () => {
    const { ob, events, repos } = setup();
    ob.goto('welcome');
    ob.advance('welcome', 'done', 'start');
    ob.advance('start', 'skipped', 'model');
    repos.accounts.create({ provider: 'anthropic', kind: 'cli', label: 'Claude', config: { configDir: null } });
    ob.trackTest('model', true);
    const s = await ob.finish();
    await ob.finish();
    expect(events('onboarding_step')).toEqual([
      { step: 'welcome', outcome: 'done' },
      { step: 'start', outcome: 'skipped' },
      { step: 'model', outcome: 'test_ok' },
    ]);
    const fin = events('onboarding_finished');
    expect(fin).toHaveLength(1);
    expect(fin[0]).toMatchObject({ connected: ['model'], skipped: ['start'] });
    expect(fin[0].elapsedMs).toBeGreaterThan(0);
    expect(s.finishedAt).not.toBeNull();
    expect(s.done.done).toBe('done');
  });

  it('finishing records the start choice only when unset and never changes an autonomy level', async () => {
    const { ob, repos } = setup();
    repos.autonomy.set('brain.write', 'act_and_report');
    await ob.finish();
    expect(repos.settings.get('first_run_choice')).toBe('observe');
    expect(repos.autonomy.level('brain.write')).toBe('act_and_report');
    expect(
      repos.autonomy
        .list()
        .filter((t) => t.kind !== 'brain.write')
        .every((t) => t.autonomy === 'observe'),
    ).toBe(true);
    const b = setup();
    b.repos.settings.set('first_run_choice', 'import');
    await b.ob.finish();
    expect(b.repos.settings.get('first_run_choice')).toBe('import');
  });

  it('Run setup again goes back to step 1 and keeps everything else', async () => {
    const { ob } = setup();
    ob.advance('welcome', 'done', 'start');
    ob.advance('start', 'done', 'model');
    const finished = await ob.finish();
    const again = ob.restart();
    expect(again.step).toBe('welcome');
    expect(again.done).toEqual(finished.done);
    expect(again.finishedAt).toBe(finished.finishedAt);
  });

  it('Test on the model step reports model, account and cost, and tracks failures', async () => {
    let fail = false;
    const { ob, repos, events } = setup({
      complete: async (_a, modelId) => {
        if (fail) throw new Error('claude CLI not found');
        return { text: 'OK', costUsd: 0.0001, servedModel: modelId };
      },
    });
    const a = repos.accounts.create({ provider: 'anthropic', kind: 'cli', label: 'Claude', config: { configDir: null } });
    const model = testModelFor(repos, a);
    expect(model).toBe('claude-haiku-4-5');
    expect(await ob.testModel(a, model)).toEqual({ account: 'Claude', model: 'claude-haiku-4-5', text: 'OK', costUsd: 0.0001 });
    fail = true;
    await expect(ob.testModel(a, model)).rejects.toThrow(/not found/);
    expect(events('onboarding_step').map((e) => e.outcome)).toEqual(['test_ok', 'test_failed']);
  });

  it('tests on the cheap tier when it is on the account provider; Codex on its default model', () => {
    const { repos } = setup();
    const codex = repos.accounts.create({ provider: 'openai', kind: 'cli', label: 'ChatGPT', config: { configDir: null } });
    expect(testModelFor(repos, codex)).toBeNull();
    repos.settings.set('cheap_provider_id', 'openai');
    repos.settings.set('cheap_model_id', 'some-mini');
    expect(testModelFor(repos, codex)).toBe('some-mini');
  });

  it('summarises what each step is set up with', () => {
    const { repos } = setup();
    repos.accounts.create({ provider: 'anthropic', kind: 'cli', label: 'A', config: { configDir: null } });
    repos.accounts.create({ provider: 'anthropic', kind: 'cli', label: 'B', config: {} });
    repos.settings.set('first_run_choice', 'observe');
    const c = connectedSummary({
      repos,
      ghLogin: 'someone',
      oncall: { connected: true, system: 'Rootly', awsEnvs: 1, newRelicKey: false },
      quietHours: { enabled: true, start: '19:00', end: '08:00' },
    });
    expect(c).toEqual({
      start: 'Everything in Observe',
      model: 'A, B',
      failover: '2 Anthropic accounts',
      github: '@someone',
      oncall: 'Rootly',
      logs: '1 AWS environment',
      notify: 'Quiet 19:00–08:00',
    });
  });

  it('aggregates the Metrics tile per step', async () => {
    const { ob, db } = setup();
    ob.advance('welcome', 'done', 'start');
    ob.advance('start', 'skipped', 'model');
    ob.trackTest('github', false, 'gh is not logged in');
    await ob.finish();
    const m = onboardingMetrics(db);
    expect(m.started).toBe(1);
    expect(m.finished).toBe(1);
    expect(m.medianElapsedMs).toBeGreaterThan(0);
    expect(m.steps).toEqual([
      { step: 'welcome', done: 1, skipped: 0, testOk: 0, testFailed: 0 },
      { step: 'start', done: 0, skipped: 1, testOk: 0, testFailed: 0 },
      { step: 'github', done: 0, skipped: 0, testOk: 0, testFailed: 1 },
    ]);
  });
});
