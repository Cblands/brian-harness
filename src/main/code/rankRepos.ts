/**
 * Configured repos ranked by how often texts name them (weighted), best first; repos never named
 * are left out. A name counts where it stands on its own or as part of a longer identifier
 * ("/aws/lambda/billing-svc-prod-x", "acme/orders", "orders_api"), not inside a domain or an email
 * ("acme.com", "me@acme"). Ties go to the longer (more specific) name.
 */
export function rankRepos(slugs: string[], texts: { text: string; weight: number }[]): string[] {
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // "acme/orders" names orders, not a repo called acme: drop the owners' prefixes first.
  const owners = [...new Set(slugs.map((x) => x.split('/')[0]!.toLowerCase()).filter(Boolean))];
  const ownerRe = owners.length ? new RegExp(`(?<![a-z0-9-])(?:${owners.map(esc).join('|')})/`, 'g') : null;
  const prepared = texts.map((t) => ({ text: ownerRe ? t.text.toLowerCase().replace(ownerRe, '/') : t.text.toLowerCase(), weight: t.weight }));
  const scored = slugs.map((slug) => {
    const name = (slug.split('/').pop() ?? slug).toLowerCase();
    const variants = [...new Set([name, name.replace(/-/g, '_'), name.replace(/_/g, '-')])];
    const re = new RegExp(`(?<![a-z0-9@.])(?:${variants.map(esc).join('|')})(?![a-z0-9]|\\.[a-z])`, 'g');
    const score = prepared.reduce((sum, t) => sum + (t.text.match(re)?.length ?? 0) * t.weight, 0);
    return { slug, name, score };
  });
  return scored
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || b.name.length - a.name.length)
    .map((x) => x.slug);
}
