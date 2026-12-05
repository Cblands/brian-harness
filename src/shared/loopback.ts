/** True for a host name that is this Mac (`URL.hostname` keeps the brackets on an IPv6 address). */
export function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

/**
 * True for an address that credentials may be sent to: `https` anywhere, plain `http` on this Mac
 * only (a local model server, a test). Anything sent over `http` to another machine can be read on
 * the way.
 */
export function isSecureOrLocal(url: URL): boolean {
  return url.protocol === 'https:' || (url.protocol === 'http:' && isLoopbackHost(url.hostname));
}
