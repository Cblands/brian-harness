/** How long a mute can last, counted from the moment it is chosen. `days: null` lasts until it is removed. */
export const MUTE_DURATIONS = [
  { key: 'day', days: 1, label: 'for a day' },
  { key: 'week', days: 7, label: 'for a week' },
  { key: 'month', days: 30, label: 'for a month' },
  { key: 'forever', days: null, label: 'until unmuted' },
] as const satisfies readonly { key: string; days: number | null; label: string }[];

/** What the PR menu's mute lasts. */
export const DEFAULT_MUTE_DAYS = 7;
