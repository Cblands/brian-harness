export const AGENT_TIMEOUT_MS = 30 * 60_000;

/** Resolves after `ms`, or at once when the job is stopped. */
export const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true });
  });

/** Claude Code allow rules for a repo command (exact, and with arguments). */
export function commandRules(...commands: (string | null | undefined)[]): string[] {
  return commands.filter((c): c is string => !!c?.trim()).flatMap((c) => [`Bash(${c.trim()})`, `Bash(${c.trim()}:*)`]);
}
