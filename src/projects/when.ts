// When a project was last edited, as the projects grid says it: "Edited just now", "Edited 5 min
// ago", "Edited today at 14:05", "Edited yesterday at 09:30", "Edited Monday at 18:00",
// "Edited 12 Dec", "Edited 12 Dec 2025".
// Plain functions, quick to test (`npm run test:ui`).

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** `at` and `now` are milliseconds since 1970; `locale` sets the words and the clock (the computer's by default). */
export function editedWhen(at: number, now: number, locale?: string): string {
  const ago = now - at;
  if (ago < MINUTE) return 'Edited just now';
  if (ago < 60 * MINUTE) return `Edited ${Math.floor(ago / MINUTE)} min ago`;
  const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(at);
  const days = dayNumber(now) - dayNumber(at);
  if (days === 0) return `Edited today at ${time}`;
  if (days === 1) return `Edited yesterday at ${time}`;
  if (days > 1 && days < 7) return `Edited ${new Intl.DateTimeFormat(locale, { weekday: 'long' }).format(at)} at ${time}`;
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
  return `Edited ${new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) }).format(at)}`;
}

/** Days since 1970 on the computer's calendar, so "yesterday" turns over at its midnight. */
function dayNumber(ms: number): number {
  const d = new Date(ms);
  return Math.round((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(1970, 0, 1)) / DAY);
}
