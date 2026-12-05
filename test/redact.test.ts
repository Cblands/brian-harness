import { describe, expect, it } from 'vitest';
import { redactSecrets } from '@shared/redact';

/**
 * [what it is, the text, the secret part that must be gone, what must remain].
 *
 * A value with the shape of a real key is written in two pieces and joined when the test runs, here and in
 * the other test files. All of them are made up, but a secret scanner reads the file, not the values, and
 * would stop a push over a literal that has a live key's shape.
 */
const CASES: [string, string, string, string][] = [
  ['Anthropic key', 'key sk-' + 'ant-api03-abcdefghijklmnopqrstuv ok', 'abcdefghijklmnop', 'key [redacted] ok'],
  ['OpenAI project key', 'sk-' + 'proj-abcdefghijklmnopqrstuv', 'abcdefghijkl', '[redacted]'],
  ['Stripe key', 'sk_' + 'live_abcdefghijklmnop1234', 'abcdefgh', '[redacted]'],
  ['GitHub token', 'gh' + 'p_abcdefghijklmnopqrstuvwxyz12', 'abcdefgh', '[redacted]'],
  ['GitHub fine-grained token', 'github_' + 'pat_11ABCDEFG0abcdefghijkl_mnop', 'ABCDEFG0', '[redacted]'],
  ['GitLab token', 'gl' + 'pat-abcdefghijklmnopqrst', 'abcdefgh', '[redacted]'],
  ['AWS access key id', 'AK' + 'IAABCDEFGHIJKLMNOP', 'ABCDEFGH', '[redacted]'],
  ['Slack token', 'xo' + 'xb-1234567890-abcdefghij', '1234567890', '[redacted]'],
  ['Slack webhook', 'https://hooks.slack' + '.com/services/T000/B000/abcdefghijkl', 'abcdefghijkl', 'https://hooks.slack.com/services/[redacted]'],
  ['Google key', 'AI' + 'zaSyA-abcdefghijklmnopqrstuvwxyz12345', 'abcdefgh', '[redacted]'],
  ['JWT', 'ey' + 'JhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop', 'eyJzdWIi', '[redacted]'],
  ['New Relic key', 'NR' + 'AK-ABCDEFGHIJKLMNOPQRSTUVWX', 'ABCDEFGH', '[redacted]'],
  ['Atlassian token', 'AT' + 'ATT3xFfGF0abcdefghijklmnopqrstuv=1A2B3C4D', 'xFfGF0abc', '[redacted]'],
  ['Rootly token', 'root' + 'ly_abcdef0123456789abcdef0123456789', 'abcdef0123', '[redacted]'],
  ['npm token', 'np' + 'm_abcdefghijklmnopqrstuvwxyz0123456789', 'abcdefgh', '[redacted]'],
  ['private key block', 'a\n-----BEGIN RSA' + ' PRIVATE KEY-----\nMIIEow\nIBAAKC\n-----END RSA PRIVATE KEY-----\nb', 'MIIEow', 'a\n[redacted]\nb'],
  ['private key block cut off', 'a\n-----BEGIN OPE' + 'NSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXk', 'b3Blbn', 'a\n[redacted]'],
  ['Authorization header', 'Authorization: Bearer abc123def456ghi789', 'abc123def456', 'Authorization: [redacted]'],
  ['Authorization header in JSON', '{"Authorization": "Basic dXNlcjpwYXNzd29yZA==", "x": 1}', 'dXNlcjpw', '{"Authorization": [redacted], "x": 1}'],
  ['bare Bearer token', 'curl sent Bearer abc123def456ghi789 to the API', 'abc123def456', 'curl sent Bearer [redacted] to the API'],
  ['OpsGenie key', 'GenieKey 12345678-90ab-cdef-1234-567890abcdef', '90ab-cdef', 'GenieKey [redacted]'],
  ['API key header', 'x-api-key: abcdef0123456789', 'abcdef0123', 'x-api-key: [redacted]'],
  ['cookie', 'Cookie: session=abcdef0123456789; theme=dark', 'abcdef0123', 'Cookie: [redacted]'],
  ['password in YAML', 'password: hunter2hunter2 ok', 'hunter2', 'password: [redacted] ok'],
  ['password in JSON', '{"password": "hunter2!", "user": "ada"}', 'hunter2', '{"password": [redacted], "user": "ada"}'],
  ['single-quoted secret', "client_secret = 'abcd efgh'", 'abcd efgh', 'client_secret = [redacted]'],
  [
    'AWS secret in a credentials file',
    'aws_secret_access_key=wJalrXUtn' + 'FEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    'wJalrXUtnFEMI',
    'aws_secret_access_key=[redacted]',
  ],
  ['AWS secret in the environment', 'AWS_SECRET_ACCESS_KEY=wJalrXUtn' + 'FEMI/K7MDENG', 'wJalrXUtnFEMI', 'AWS_SECRET_ACCESS_KEY=[redacted]'],
  ['session token', 'aws_session_token = FQoGZXIvYXdzEJr//////////wEaDO', 'FQoGZXIv', 'aws_session_token = [redacted]'],
  ['token in a query string', 'GET /cb?access_token=abcdef123456&state=xyz', 'abcdef123456', 'GET /cb?access_token=[redacted]&state=xyz'],
  [
    'signed URL',
    'https://s3.example.com/k?X-Amz-Signature=0123456789abcdef&X-Amz-Expires=300',
    '0123456789abcdef',
    'X-Amz-Signature=[redacted]&X-Amz-Expires=300',
  ],
  ['password in a URL', 'postgres://orders:s3cr3tpw@db.internal:5432/orders', 's3cr3tpw', 'postgres://orders:[redacted]@db.internal:5432/orders'],
  ['password in an https URL', 'https://deploy:hunter2@git.example.com/acme/web.git', 'hunter2', 'https://deploy:[redacted]@git.example.com/acme/web.git'],
  ['api key assignment', 'OPSGENIE_API_KEY="abcdef-012345"', 'abcdef-012345', 'OPSGENIE_API_KEY=[redacted]'],
];

describe('secret redaction', () => {
  for (const [what, text, secret, kept] of CASES) {
    it(`hides: ${what}`, () => {
      const out = redactSecrets(text);
      expect(out).not.toContain(secret);
      expect(out).toContain(kept);
      // Redacting twice changes nothing more.
      expect(redactSecrets(out)).toBe(out);
    });
  }

  it('leaves ordinary text alone', () => {
    const plain = [
      'Bearer authentication is required for this endpoint.',
      'total_token_count=120000, max_tokens: 4096, tokens: 123456',
      'The tokenizer splits on whitespace; the author: Ada Lovelace.',
      'See https://example.com/docs/passwords for the policy.',
      'git clone https://github.com/acme/web.git at 3f2a1b9c0d',
      'ssh git@github.com:acme/web.git',
      'P2 #101: DB timeouts on orders-api (pool exhausted, 30s)',
      '{"events": [], "nextToken": "Bxkq6kVGFtq2y_MoigeqscPOdhXVbhiVtLoAmXb5jCrI", "nextForwardToken": "f/38912345678901234567890"}',
      'aws logs filter-log-events --starting-token abcdefghijklmnop --next-token=abcdefghijklmnop',
    ].join('\n');
    expect(redactSecrets(plain)).toBe(plain);
  });

  it('leaves source code readable when asked to, and still hides real tokens in it', () => {
    const code = [
      'password: string;',
      'const token = getToken(user);',
      'api_key = os.environ["API_KEY"]',
      '+  secret: process.env.SECRET,',
      '  cookie: req.headers.cookie,',
    ].join('\n');
    expect(redactSecrets(code, { code: true })).toBe(code);
    expect(redactSecrets(code)).not.toBe(code);
    const leaked = `+const key = '${'sk-'}ant-api03-abcdefghijklmnopqrstuv';\n+const db = 'postgres://orders:s3cr3tpw@db.internal/orders';`;
    const out = redactSecrets(leaked, { code: true });
    expect(out).not.toContain('abcdefghijklmnop');
    expect(out).not.toContain('s3cr3tpw');
  });

  it('is quick on long text without separators', () => {
    const blob = 'secretsecretsecret'.repeat(20_000) + 'A'.repeat(300_000);
    const started = Date.now();
    redactSecrets(blob);
    expect(Date.now() - started).toBeLessThan(1500);
  });
});
