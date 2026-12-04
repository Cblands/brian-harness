/** Quiet hours: banners are suppressed; items still accrue. */
export interface QuietHours {
  enabled: boolean;
  /** Local "HH:MM"; the window may span midnight. */
  start: string;
  end: string;
  /** All of Saturday and Sunday. */
  weekends: boolean;
}

export const DEFAULT_QUIET_HOURS: QuietHours = { enabled: true, start: '19:00', end: '08:00', weekends: true };

const minutes = (hhmm: string) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  return m ? Math.min(23, Number(m[1])) * 60 + Math.min(59, Number(m[2])) : 0;
};

export function isQuiet(q: QuietHours, at: Date): boolean {
  if (!q.enabled) return false;
  if (q.weekends && (at.getDay() === 0 || at.getDay() === 6)) return true;
  const now = at.getHours() * 60 + at.getMinutes();
  const s = minutes(q.start);
  const e = minutes(q.end);
  if (s === e) return false;
  return s < e ? now >= s && now < e : now >= s || now < e;
}
