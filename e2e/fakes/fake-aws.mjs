#!/usr/bin/env node
// A fake AWS for the unit tests and the smoke suite: CloudWatch Logs (AWS JSON 1.1,
// X-Amz-Target Logs_20140328.*: DescribeLogGroups, FilterLogEvents, StartQuery,
// GetQueryResults, StopQuery) and CloudWatch metrics (AWS JSON 1.0, X-Amz-Target
// GraniteServiceVersion20100801.GetMetricData / GetMetricStatistics, timestamps in epoch
// seconds), as @aws-sdk/client-cloudwatch-logs / client-cloudwatch 3.1147 and AWS CLI v2
// (2.32.14+) speak them. Signatures are not
// checked. Point the SDK at it with AWS_ENDPOINT_URL_CLOUDWATCH_LOGS / AWS_ENDPOINT_URL_CLOUDWATCH.
//
// awsFiles(dir, …) writes an AWS config + credentials pair and an SSO token cache under dir:
// a static-key profile that works, and an SSO profile whose token has expired (so the real
// credential provider throws "… run 'aws sso login' …").
//   node e2e/fakes/fake-aws.mjs [port]
import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** CloudWatch filter patterns, simplified: quoted phrases and bare terms must all appear; "-term" must not. */
export function patternMatches(pattern, message) {
  if (!pattern) return true;
  const terms = pattern.match(/-?"[^"]*"|\S+/g) ?? [];
  return terms.every((t) => {
    const neg = t.startsWith('-');
    const term = t.replace(/^-/, '').replace(/^"|"$/g, '');
    return message.includes(term) !== neg;
  });
}

export async function startFakeAws({ port = 0 } = {}) {
  const state = {
    /** logGroupName → [{ timestamp (ms), message, logStreamName }] */
    logGroups: {},
    /** `${Namespace}|${MetricName}` → [{ t (ms), v }] */
    metrics: {},
    queries: {},
    /** Every call: { target, body } */
    calls: [],
  };
  const api = {
    addLogs(group, events) {
      (state.logGroups[group] ??= []).push(...events.map((e) => ({ logStreamName: 'stream-1', ...e })));
    },
    addMetric(namespace, metric, points) {
      (state.metrics[`${namespace}|${metric}`] ??= []).push(...points);
    },
  };

  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const target = String(req.headers['x-amz-target'] ?? '');
      const [service, op] = target.split('.');
      const body = raw ? JSON.parse(raw) : {};
      state.calls.push({ target, body });
      const json11 = (status, obj) => {
        res.writeHead(status, { 'content-type': 'application/x-amz-json-1.1', 'x-amzn-requestid': randomUUID() });
        res.end(JSON.stringify(obj));
      };
      const json10 = (status, obj) => {
        res.writeHead(status, { 'content-type': 'application/x-amz-json-1.0', 'x-amzn-requestid': randomUUID() });
        res.end(JSON.stringify(obj));
      };
      if (service === 'Logs_20140328') {
        const notFound = (name) => json11(400, { __type: 'ResourceNotFoundException', message: `The specified log group does not exist: ${name}` });
        if (op === 'DescribeLogGroups') {
          const groups = Object.keys(state.logGroups)
            .filter((g) => !body.logGroupNamePrefix || g.startsWith(body.logGroupNamePrefix))
            .sort()
            .slice(0, body.limit ?? 50)
            .map((logGroupName) => ({
              logGroupName,
              creationTime: 0,
              retentionInDays: 30,
              arn: `arn:aws:logs:fake:000000000000:log-group:${logGroupName}:*`,
              storedBytes: 0,
            }));
          return json11(200, { logGroups: groups });
        }
        if (op === 'FilterLogEvents') {
          const events = state.logGroups[body.logGroupName ?? body.logGroupIdentifier];
          if (!events) return notFound(body.logGroupName);
          const hits = events
            .filter(
              (e) =>
                (body.startTime == null || e.timestamp >= body.startTime) &&
                (body.endTime == null || e.timestamp <= body.endTime) &&
                patternMatches(body.filterPattern, e.message),
            )
            .sort((a, b) => a.timestamp - b.timestamp)
            .slice(0, body.limit ?? 10_000)
            .map((e, i) => ({ ...e, ingestionTime: e.timestamp, eventId: String(i) }));
          return json11(200, { events: hits, searchedLogStreams: [] });
        }
        if (op === 'StartQuery') {
          const groups = body.logGroupNames ?? body.logGroupIdentifiers ?? [];
          for (const g of groups) if (!state.logGroups[g]) return notFound(g);
          const queryId = randomUUID();
          // "filter @message like /x/" narrows the rows; everything else returns @timestamp/@message.
          const like = /like\s+\/([^/]+)\//.exec(body.queryString)?.[1];
          const rows = groups
            .flatMap((g) => state.logGroups[g])
            .filter((e) => e.timestamp >= body.startTime * 1000 && e.timestamp <= body.endTime * 1000 + 999 && (!like || new RegExp(like).test(e.message)))
            .sort((a, b) => b.timestamp - a.timestamp)
            .slice(0, 50)
            .map((e) => [
              { field: '@timestamp', value: new Date(e.timestamp).toISOString().replace('T', ' ').replace('Z', '') },
              { field: '@message', value: e.message },
              { field: '@ptr', value: 'ptr' },
            ]);
          state.queries[queryId] = { polls: 0, rows };
          return json11(200, { queryId });
        }
        if (op === 'GetQueryResults') {
          const q = state.queries[body.queryId];
          if (!q) return json11(400, { __type: 'ResourceNotFoundException', message: 'Query does not exist' });
          // Running on the first poll, Complete after.
          if (q.polls++ === 0) return json11(200, { status: 'Running', results: [] });
          return json11(200, {
            status: 'Complete',
            results: q.rows,
            statistics: { recordsMatched: q.rows.length, recordsScanned: q.rows.length * 10, bytesScanned: 1000 },
          });
        }
        if (op === 'StopQuery') return json11(200, { success: true });
        return json11(400, { __type: 'UnknownOperationException', message: op });
      }
      if (service === 'GraniteServiceVersion20100801' && op === 'GetMetricData') {
        const results = (body.MetricDataQueries ?? []).map((q) => {
          const m = q.MetricStat?.Metric ?? {};
          const pts = (state.metrics[`${m.Namespace}|${m.MetricName}`] ?? [])
            .filter((p) => p.t >= body.StartTime * 1000 && p.t <= body.EndTime * 1000)
            .sort((a, b) => a.t - b.t);
          return { Id: q.Id, Label: m.MetricName, Timestamps: pts.map((p) => Math.floor(p.t / 1000)), Values: pts.map((p) => p.v), StatusCode: 'Complete' };
        });
        return json10(200, { MetricDataResults: results, Messages: [] });
      }
      if (service === 'GraniteServiceVersion20100801' && op === 'GetMetricStatistics') {
        const pts = (state.metrics[`${body.Namespace}|${body.MetricName}`] ?? []).filter((p) => p.t >= body.StartTime * 1000 && p.t <= body.EndTime * 1000);
        const stats = body.Statistics ?? ['Average'];
        return json10(200, {
          Label: body.MetricName,
          Datapoints: pts.map((p) => ({ Timestamp: Math.floor(p.t / 1000), Unit: 'Percent', ...Object.fromEntries(stats.map((st) => [st, p.v])) })),
        });
      }
      json10(400, { __type: 'UnknownOperationException', message: target || 'no target' });
    });
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${server.address().port}`, state, ...api, close: () => server.close() };
}

/**
 * Writes an isolated ~/.aws under `home`: profile `fake-static` (static keys, works) and
 * profile `fake-sso` (an sso-session whose cached token expired, so it needs `aws sso login`).
 * Returns the env vars to run the SDK against it.
 */
export function awsFiles(home, { region = 'us-east-1' } = {}) {
  const aws = join(home, '.aws');
  mkdirSync(join(aws, 'sso', 'cache'), { recursive: true });
  const config = [
    '[profile fake-static]',
    `region = ${region}`,
    '',
    '[profile fake-sso]',
    'sso_session = fake-session',
    'sso_account_id = 000000000000',
    'sso_role_name = ReadOnly',
    `region = ${region}`,
    '',
    '[sso-session fake-session]',
    'sso_start_url = https://fake.awsapps.com/start',
    `sso_region = ${region}`,
    'sso_registration_scopes = sso:account:access',
    '',
  ].join('\n');
  writeFileSync(join(aws, 'config'), config);
  writeFileSync(join(aws, 'credentials'), '[fake-static]\naws_access_key_id = AKIAFAKEFAKEFAKE\naws_secret_access_key = fake-secret\n');
  // The SDK names the cache file sha1(<sso-session name>).json; this token expired an hour ago and can't be refreshed.
  const file = createHash('sha1').update('fake-session').digest('hex');
  writeFileSync(
    join(aws, 'sso', 'cache', `${file}.json`),
    JSON.stringify({ accessToken: 'expired', expiresAt: new Date(Date.now() - 3_600_000).toISOString(), region, startUrl: 'https://fake.awsapps.com/start' }),
  );
  return { HOME: home, AWS_CONFIG_FILE: join(aws, 'config'), AWS_SHARED_CREDENTIALS_FILE: join(aws, 'credentials') };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const s = await startFakeAws({ port: Number(process.argv[2] ?? 0) });
  s.addLogs('/app/orders', [{ timestamp: Date.now() - 60_000, message: 'ERROR db timeout' }]);
  console.log(`${s.base}  (AWS_ENDPOINT_URL_CLOUDWATCH_LOGS=${s.base} AWS_ENDPOINT_URL_CLOUDWATCH=${s.base})`);
}
