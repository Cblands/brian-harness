/**
 * The brain's core profile: a short Markdown document about
 * the user that rides on every chat turn's system prompt. Stored per "## " section in
 * `brain_profile`; HTML comments are the template's hints and never reach a model.
 */
export const MAX_PROFILE_TOKENS = 2000;

/** The starting text: headings and hints only, nothing about anyone. */
export const PROFILE_TEMPLATE = [
  '## Who I am',
  '<!-- Your role and what you work on, in a line or two. -->',
  '',
  '## Teams',
  '<!-- The teams you belong to and what each one owns. -->',
  '',
  '## Services I own',
  '<!-- One line per service: name, what it does, where it runs, where its logs and dashboards live. -->',
  '',
  '## Environments',
  '<!-- Your environments (e.g. staging, production): AWS account or profile label, region, New Relic account. -->',
  '',
  '## Voice',
  '<!-- How replies should sound: tone, length, words to avoid. -->',
  '',
].join('\n');

/** Rough token count for English and code (about 4 characters a token); good enough for a cap. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export interface ProfileSection {
  /** The "## " heading text; '' for anything before the first heading. */
  section: string;
  content: string;
}

/** Splits a profile into its "## " sections (document order). Repeated headings get a suffix. */
export function splitProfile(markdown: string): ProfileSection[] {
  const out: ProfileSection[] = [];
  const seen = new Map<string, number>();
  let cur: ProfileSection = { section: '', content: '' };
  const lines: string[] = [];
  const flush = () => {
    const content = lines.join('\n').replace(/^\n+|\s+$/g, '');
    if (cur.section || content) out.push({ section: cur.section, content });
    lines.length = 0;
  };
  for (const line of markdown.replace(/\r\n/g, '\n').split('\n')) {
    const h = /^##\s+(.+?)\s*#*\s*$/.exec(line);
    if (h && !/^###/.test(line)) {
      flush();
      const n = (seen.get(h[1]!) ?? 0) + 1;
      seen.set(h[1]!, n);
      cur = { section: n === 1 ? h[1]! : `${h[1]!} (${n})`, content: '' };
    } else lines.push(line);
  }
  flush();
  return out;
}

export function joinProfile(sections: ProfileSection[]): string {
  return sections
    .map((s) => (s.section ? `## ${s.section}\n${s.content}`.trimEnd() : s.content))
    .filter(Boolean)
    .join('\n\n')
    .concat(sections.length ? '\n' : '');
}

/**
 * What a model sees: hints (HTML comments) removed, and sections left empty dropped. Null
 * when nothing is filled in, so an untouched template costs no tokens.
 */
export function profileForPrompt(markdown: string | null | undefined): string | null {
  if (!markdown) return null;
  // Until nothing changes: taking one comment out can leave the two halves of another next to each other.
  let text = markdown;
  for (let before = ''; before !== text;) {
    before = text;
    text = text.replace(/<!--[\s\S]*?-->/g, '');
  }
  const sections = splitProfile(text)
    .map((s) => ({ ...s, content: s.content.replace(/\n{3,}/g, '\n\n').trim() }))
    .filter((s) => s.content);
  if (!sections.length) return null;
  return `# About the user\n\n${joinProfile(sections).trim()}`;
}

export interface ProfileInfo {
  markdown: string;
  /** Estimated tokens of what models receive (hints excluded). */
  promptTokens: number;
  maxTokens: number;
  updatedAt: number | null;
}
