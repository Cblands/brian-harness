import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { awsFiles, startFakeAws } from '../fakes/fake-aws.mjs';
import { startFakeNewRelic } from '../fakes/fake-newrelic.mjs';
import { startFakeOpsGenie } from '../fakes/fake-opsgenie.mjs';

/** The user every on-call area acts as: the alerts' owner and the account on call. */
export const ME = 'me@example.com';

/**
 * The outside world for the on-call areas: the fake alert server (OpsGenie, and the same state
 * as JSM Operations and Rootly), fake AWS with two recent ERROR lines in /app/orders, fake New
 * Relic with one NRQL answer, and an isolated home folder whose ~/.aws has a working profile and
 * an expired SSO session. `env` points the app at all of it.
 */
export async function startOncallWorld(outDir) {
  const og = await startFakeOpsGenie();
  const aws = await startFakeAws();
  const nr = await startFakeNewRelic();
  const awsHome = join(outDir, 'oncall-home');
  rmSync(awsHome, { recursive: true, force: true });
  const now = Date.now();
  aws.addLogs('/app/orders', [
    { timestamp: now - 20 * 60_000, message: 'ERROR db timeout: pool exhausted' },
    { timestamp: now - 10 * 60_000, message: 'ERROR db timeout: pool exhausted' },
  ]);
  nr.state.nrql = { TransactionError: [{ count: 37 }] };
  const env = {
    ...awsFiles(awsHome),
    AWS_ENDPOINT_URL_CLOUDWATCH_LOGS: aws.base,
    AWS_ENDPOINT_URL_CLOUDWATCH: aws.base,
    BRIAN_OPSGENIE_URL: og.base,
    BRIAN_ATLASSIAN_URL: og.base,
    BRIAN_ROOTLY_URL: og.base,
    BRIAN_NEWRELIC_URL: nr.url,
  };
  const close = () => {
    og.close();
    aws.close();
    nr.close();
  };
  return { og, aws, nr, awsHome, env, close };
}
