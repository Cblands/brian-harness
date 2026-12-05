/**
 * Secret-looking strings are replaced with `[redacted]`. This is the one function for it: it runs
 * wherever text Brian did not write is stored (notes, search tables, process logs) or sent on (to a
 * model, an embedding account, a digest), so a key that was pasted into an alert, a log line or a pull
 * request does not get a second home in Brian's data folder or a trip to another provider.
 *
 * It is a net, not a guarantee: it knows the shapes below and nothing else. Each shape has a test in
 * `test/redact.test.ts`; add the test with the pattern.
 */

const HIDDEN = '[redacted]';

/** Rules run in order. `$1`, `$2` keep the parts of the match that are not the secret. */
const SHAPES: [RegExp, string][] = [
  // A private key block, or the start of one that was cut off.
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, HIDDEN],
  // scheme://user:password@host keeps the user and the host.
  [/\b([a-z][a-z0-9+.-]{1,20}:\/\/[^\s/:@]*):[^\s/@]+@/gi, `$1:${HIDDEN}@`],
  // A Slack webhook address is itself the credential.
  [/(https:\/\/hooks\.slack\.com\/services\/)[A-Za-z0-9/]+/g, `$1${HIDDEN}`],
  // "Bearer <token>" anywhere else. The token must hold a digit, so prose ("Bearer authentication") is kept.
  [/\b(Bearer|Basic|GenieKey)(\s+)(?=[A-Za-z0-9._~+/=-]*\d)[A-Za-z0-9._~+/=-]{8,}/gi, `$1$2${HIDDEN}`],

  // Tokens with a known shape.
  [/\bsk-(?:ant-|proj-|admin-|svcacct-)?[A-Za-z0-9_-]{16,}/g, HIDDEN], // Anthropic, OpenAI
  [/\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}/g, HIDDEN], // Stripe
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, HIDDEN], // GitHub
  [/\bglpat-[A-Za-z0-9_-]{20,}/g, HIDDEN], // GitLab
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, HIDDEN], // AWS access key ids
  [/\bxox[abeprs]-[A-Za-z0-9-]{10,}/g, HIDDEN], // Slack
  [/\bAIza[0-9A-Za-z_-]{30,}/g, HIDDEN], // Google
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, HIDDEN], // JWT
  [/\bNR(?:AK|II|IQ|AL)-[A-Za-z0-9]{20,}/g, HIDDEN], // New Relic
  [/\bAT[A-Z]TT3[A-Za-z0-9_=-]{20,}/g, HIDDEN], // Atlassian
  [/\brootly_[A-Za-z0-9]{20,}/g, HIDDEN], // Rootly
  [/\bnpm_[A-Za-z0-9]{30,}/g, HIDDEN], // npm
];

// name = value, name: value and "name": "value", where the name says the value is a secret
// (`password`, `AWS_SECRET_ACCESS_KEY`, `client-secret`, `access_token`, `X-Amz-Signature`). The
// name is kept. A value that is only a number is kept: `total_token_count=1200` is not a secret. So
// is a paging token (`nextToken`), which a model has to send back to read the next page.

// Headers that carry a credential: the whole value goes, scheme word included.
const HEADER: [RegExp, string] = [
  /\b((?:proxy-)?authorization|(?:set-)?cookie|x-api-key|x-auth-token)(["']?\s*[:=]\s*)(\[redacted\]|"[^"\n]*"|'[^'\n]*'|[^\n]+)/gi,
  `$1$2${HIDDEN}`,
];

// Source code is full of such names with ordinary values (`password: string`, `token = getToken()`),
// and of header names (`cookie: req.headers.cookie`), so text that is mostly code is redacted by shape only.
const ASSIGNMENT: [RegExp, string] = [
  /((?<!next[_-]?|forward[_-]?|backward[_-]?|continuation[_-]?|starting[_-]?|page[_-]?)(?:password|passwd|passphrase|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credentials?|signature)(?:[_-][A-Za-z0-9_-]*)?["']?\s*[:=]\s*)(?!\d+(?:\.\d+)?(?![^\s,;&"')}\]]))("[^"\n]{4,}"|'[^'\n]{4,}'|[^\s,;&"']{6,})/gi,
  `$1${HIDDEN}`,
];

/**
 * `code: true` is for text that is mostly source code (a diff, a review of one): tokens with a known
 * shape and passwords in addresses are still hidden, and header lines and `name = value` pairs are
 * left alone.
 */
export function redactSecrets(text: string, opts: { code?: boolean } = {}): string {
  let out = text;
  for (const [pattern, replacement] of opts.code ? SHAPES : [...SHAPES, HEADER, ASSIGNMENT]) out = out.replace(pattern, replacement);
  return out;
}
