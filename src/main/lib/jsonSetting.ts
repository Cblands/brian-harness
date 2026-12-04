/**
 * A setting stored as JSON. The fallback stands in for a value that is missing, empty or not
 * JSON; whether what was stored has the right shape is the caller's to check.
 */
export function readJsonSetting<T>(settings: { get(key: string): string | null | undefined }, key: string, fallback: T): T {
  const raw = settings.get(key);
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
