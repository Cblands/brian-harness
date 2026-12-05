import { ALERT_PRIORITIES, isAlertPriority, type Alert, type AlertPriority } from './oncall';
import { oneLine } from './untrusted';

/**
 * Runbooks: what the investigation agent follows for an alert. Each has
 * match rules on alert fields (all set rules must hold); the first enabled runbook in order
 * that matches wins, and the built-in Default catches the rest.
 */
export interface RunbookMatch {
  /** Regular expression on the alert message (case-insensitive). */
  message?: string;
  /** The alert's alias starts with this. */
  aliasPrefix?: string;
  /** The alert has at least one of these tags (case-insensitive). */
  tagsAny?: string[];
  /** The alert's source equals this (case-insensitive; * matches any run of characters). */
  source?: string;
  /** One of these priorities. */
  priorities?: AlertPriority[];
}

export interface Runbook {
  id: string;
  name: string;
  match: RunbookMatch;
  /** Markdown the agent follows; {{alert.message}}, {{alert.details.<key>}}, {{env}} … are filled in. */
  body: string;
  /** The AWS environment label this runbook's logs live in (fills {{env}}). */
  logEnv: string | null;
  /** The repos (owner/name) the service's code lives in: where fixes are planned. Empty = all configured repos. */
  repos: string[];
  enabled: boolean;
  /** Run the investigation again when the alert changes (alert.updated). */
  reinvestigateOnUpdate: boolean;
  /** An investigation that says "noise" may propose closing the alert (opsgenie.close autonomy still applies). */
  autoClose: boolean;
  /** The built-in Default: matches everything, always last, can't be deleted. */
  isDefault: boolean;
  position: number;
  createdAt: number;
  updatedAt: number;
}

export type RunbookInput = Pick<Runbook, 'name' | 'match' | 'body' | 'logEnv' | 'enabled' | 'reinvestigateOnUpdate' | 'autoClose'> & { repos?: string[] };

export const DEFAULT_RUNBOOK_BODY = [
  '# Default runbook',
  '',
  'No runbook matched {{alert.message}}, so investigate from first principles and say so.',
  '',
  '## What to check',
  '1. The alert itself: its description, details, notes and activity log (alert_notes, alert_logs), and how many alerts this incident holds.',
  "2. AWS ({{env}}) with aws_cli: find the service's log groups (logs describe-log-groups --log-group-name-prefix …), look for errors around the alert time (logs filter-log-events, or logs start-query + get-query-results for counts), check the resource's state and metrics (ecs describe-services, rds describe-db-instances, cloudwatch get-metric-statistics), and recent changes (the deployments in ecs describe-services, rds describe-events, autoscaling describe-scaling-activities).",
  '3. If New Relic is configured, check recent incidents (nr_recent_incidents) and the error rate or latency of the entity named in the alert (nr_entity_search, then nr_nrql).',
  '',
  '## Safe first actions',
  '- Acknowledge only if the evidence shows a real problem someone should own now.',
  '- Never restart, scale or change anything; Brian only reads.',
  '',
  '## Escalate to',
  '- The owning team of the service, if the profile names one.',
].join('\n');

const lc = (s: string | null | undefined) => (s ?? '').toLowerCase();

function globIs(glob: string, value: string): boolean {
  return new RegExp(
    `^${glob
      .split('*')
      .map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*')}$`,
    'i',
  ).test(value);
}

/** A regex that can't compile matches nothing (the editor reports it). */
export function regexError(re: string | undefined): string | null {
  if (!re) return null;
  try {
    new RegExp(re, 'i');
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

export type MatchableAlert = Pick<Alert, 'message' | 'alias' | 'tags' | 'source' | 'priority'>;

export function runbookMatches(m: RunbookMatch, a: MatchableAlert): boolean {
  if (m.message) {
    if (regexError(m.message)) return false;
    if (!new RegExp(m.message, 'i').test(a.message)) return false;
  }
  if (m.aliasPrefix && !lc(a.alias).startsWith(lc(m.aliasPrefix))) return false;
  if (m.tagsAny?.length && !a.tags.some((t) => m.tagsAny!.some((x) => lc(x) === lc(t)))) return false;
  if (m.source && !globIs(m.source, a.source ?? '')) return false;
  if (m.priorities?.length && !m.priorities.includes(a.priority)) return false;
  return true;
}

/** First enabled runbook (in position order) whose rules all match; the Default otherwise. */
export function pickRunbook<R extends Pick<Runbook, 'match' | 'enabled' | 'isDefault' | 'position'>>(runbooks: R[], a: MatchableAlert): R | null {
  const ordered = [...runbooks].sort((x, y) => Number(x.isDefault) - Number(y.isDefault) || x.position - y.position);
  return ordered.find((r) => !r.isDefault && r.enabled && runbookMatches(r.match, a)) ?? ordered.find((r) => r.isDefault) ?? null;
}

/** One line describing the rules, e.g. "message ~ /cpu/ · tags any of db". */
export function describeMatch(m: RunbookMatch): string {
  const parts = [
    m.message ? `message ~ /${m.message}/` : '',
    m.aliasPrefix ? `alias starts with ${m.aliasPrefix}` : '',
    m.tagsAny?.length ? `tags any of ${m.tagsAny.join(', ')}` : '',
    m.source ? `source ${m.source}` : '',
    m.priorities?.length ? `priority ${m.priorities.join('/')}` : '',
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'every alert';
}

/**
 * Fills {{alert.message}}, {{alert.alias}}, {{alert.priority}}, {{alert.source}},
 * {{alert.tinyId}}, {{alert.description}}, {{alert.details.<key>}} and {{env}}. Unknown
 * variables are left as they are, so a typo shows up in the report rather than vanishing.
 *
 * The runbook is the user's, and the investigator follows it; the alert's text is not. A value from
 * the alert is therefore put in as one line (no line breaks, cut at 500 characters), so it fills the
 * place the runbook gave it and cannot add steps of its own.
 */
export function renderRunbook(
  body: string,
  a: Pick<Alert, 'message' | 'alias' | 'priority' | 'source' | 'tinyId' | 'description' | 'details'>,
  env: string | null,
): string {
  return body.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (whole, name: string) => {
    if (name === 'env') return env ?? '(no AWS environment set)';
    if (name.startsWith('alert.details.')) {
      const key = name.slice('alert.details.'.length);
      return a.details[key] === undefined ? `(no detail "${key}")` : oneLine(a.details[key], 500);
    }
    const v = {
      'alert.message': a.message,
      'alert.alias': a.alias,
      'alert.priority': a.priority,
      'alert.source': a.source,
      'alert.tinyId': a.tinyId,
      'alert.description': a.description,
    }[name];
    return v === undefined ? whole : oneLine(v, 500);
  });
}

// ---------------------------------------------------------------- Markdown files

const q = (s: string) => (/^[\w./@*+-]+$/.test(s) && !/^(true|false|null|\d+)$/i.test(s) ? s : JSON.stringify(s));
const list = (xs: string[]) => `[${xs.map(q).join(', ')}]`;

/** A runbook as a Markdown file with YAML front matter (so runbooks can live in a team repo). */
export function runbookToMarkdown(r: RunbookInput & { isDefault?: boolean }): string {
  const m = r.match;
  const front = [
    '---',
    `name: ${q(r.name)}`,
    `enabled: ${r.enabled}`,
    ...(r.isDefault ? ['default: true'] : []),
    ...(r.logEnv ? [`log_env: ${q(r.logEnv)}`] : []),
    ...(r.repos?.length ? [`repos: ${list(r.repos)}`] : []),
    `reinvestigate_on_update: ${r.reinvestigateOnUpdate}`,
    `auto_close: ${r.autoClose}`,
    'match:',
    ...(m.message ? [`  message: ${JSON.stringify(m.message)}`] : []),
    ...(m.aliasPrefix ? [`  alias_prefix: ${q(m.aliasPrefix)}`] : []),
    ...(m.tagsAny?.length ? [`  tags_any: ${list(m.tagsAny)}`] : []),
    ...(m.source ? [`  source: ${q(m.source)}`] : []),
    ...(m.priorities?.length ? [`  priorities: ${list(m.priorities)}`] : []),
    '---',
  ];
  return `${front.join('\n')}\n\n${r.body.trim()}\n`;
}

function scalar(raw: string): string | boolean | null {
  const v = raw.trim();
  if (v === '' || v === 'null' || v === '~') return null;
  if (/^(true|yes)$/i.test(v)) return true;
  if (/^(false|no)$/i.test(v)) return false;
  if (v.startsWith('"')) {
    try {
      return JSON.parse(v) as string;
    } catch {
      return v.slice(1, -1);
    }
  }
  if (v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1).replace(/''/g, "'");
  return v.replace(/\s+#.*$/, '');
}

function flowList(raw: string): string[] {
  const v = raw.trim();
  const inner = v.startsWith('[') && v.endsWith(']') ? v.slice(1, -1) : v;
  return (inner.match(/"(?:[^"\\]|\\.)*"|'[^']*'|[^,]+/g) ?? []).map((x) => String(scalar(x) ?? '')).filter(Boolean);
}

/**
 * Reads a runbook file written by runbookToMarkdown (or by hand): front matter with
 * name, enabled, log_env, reinvestigate_on_update, auto_close and a match: block
 * (message, alias_prefix, tags_any, source, priorities; lists as [a, b] or "- a" lines).
 */
export function runbookFromMarkdown(text: string, fallbackName = 'Imported runbook'): RunbookInput & { isDefault: boolean } {
  const src = text.replace(/\r\n/g, '\n');
  const fm = /^---\n([\s\S]*?)\n---\n?/.exec(src);
  const body = (fm ? src.slice(fm[0].length) : src).trim();
  const top: Record<string, string> = {};
  const match: Record<string, string | string[]> = {};
  let inMatch = false;
  let listKey: string | null = null;
  for (const line of (fm?.[1] ?? '').split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const item = /^\s+-\s+(.*)$/.exec(line);
    if (item && listKey) {
      const target = inMatch ? match : top;
      const prev = target[listKey];
      target[listKey] = [...(Array.isArray(prev) ? prev : []), String(scalar(item[1]!) ?? '')];
      continue;
    }
    const kv = /^(\s*)([\w-]+):\s*(.*)$/.exec(line);
    if (!kv) continue;
    const [, indent, key, value] = kv;
    if (!indent) {
      inMatch = key === 'match';
      listKey = value!.trim() ? null : key!;
      if (!inMatch) top[key!] = value!;
    } else if (inMatch) {
      listKey = value!.trim() ? null : key!;
      match[key!] = value!.trim() ? value! : [];
    }
  }
  const bool = (k: string, d: boolean) => {
    const v = top[k] === undefined ? null : scalar(top[k]!);
    return typeof v === 'boolean' ? v : d;
  };
  const str = (v: string | string[] | undefined) => (typeof v === 'string' ? (scalar(v) as string | null) || undefined : undefined);
  const arr = (v: string | string[] | undefined) => (Array.isArray(v) ? v : typeof v === 'string' ? flowList(v) : undefined);
  const priorities = arr(match.priorities)
    ?.map((p) => p.toUpperCase())
    .filter(isAlertPriority);
  const name = (top.name !== undefined ? String(scalar(top.name) ?? '') : '') || fallbackName;
  return {
    name: name.slice(0, 120),
    enabled: bool('enabled', true),
    isDefault: bool('default', false),
    logEnv: top.log_env !== undefined ? ((scalar(top.log_env) as string | null) ?? null) : null,
    repos: top.repos !== undefined ? flowList(top.repos) : [],
    reinvestigateOnUpdate: bool('reinvestigate_on_update', false),
    autoClose: bool('auto_close', false),
    match: {
      ...(str(match.message) ? { message: str(match.message) } : {}),
      ...(str(match.alias_prefix) ? { aliasPrefix: str(match.alias_prefix) } : {}),
      ...(arr(match.tags_any)?.length ? { tagsAny: arr(match.tags_any) } : {}),
      ...(str(match.source) ? { source: str(match.source) } : {}),
      ...(priorities?.length ? { priorities: [...new Set(priorities)].sort((a, b) => ALERT_PRIORITIES.indexOf(a) - ALERT_PRIORITIES.indexOf(b)) } : {}),
    },
    body: body || DEFAULT_RUNBOOK_BODY,
  };
}

export function runbookFileName(name: string): string {
  return `${
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'runbook'
  }.md`;
}
