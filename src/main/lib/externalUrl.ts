/** True for a host name that is this Mac (`URL.hostname` keeps the brackets on an IPv6 address). */
export function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

/**
 * The web addresses Brian hands to macOS to open in the browser: `https` anywhere, and plain `http`
 * on this Mac only. Returns the address to open, or null.
 *
 * Addresses reach this from links in model answers and from servers Brian talks to (an MCP server
 * names its own sign-in page), so the address is not trusted. macOS opens any scheme with whichever
 * app registered it, which is why `file:`, `smb:` and app schemes are refused, and an address with a
 * user name in it (`https://bank.example@attacker.example`) is refused because it reads as another site.
 */
export function externalUrl(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.username || u.password) return null;
  if (u.protocol === 'https:' || (u.protocol === 'http:' && isLoopbackHost(u.hostname))) return u.toString();
  return null;
}
