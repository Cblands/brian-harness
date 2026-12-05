/**
 * How the main process tells a window's preload script which channels that window may call: one
 * extra process argument. This file is loaded by the preload script, so it imports nothing.
 */
const PREFIX = '--brian-channels=';

export function channelsArgument(channels: Iterable<string>): string {
  return `${PREFIX}${[...channels].join(',')}`;
}

/** The channels named in a process's arguments; none when the argument is missing. */
export function channelsFromArgv(argv: readonly string[]): Set<string> {
  const arg = argv.find((a) => a.startsWith(PREFIX));
  return new Set(arg ? arg.slice(PREFIX.length).split(',').filter(Boolean) : []);
}
