/** Review weeks run Monday 00:00 to Monday 00:00 in Bangkok (UTC+7, no daylight saving). */
const OFFSET_MS = 7 * 36e5;
export const DAY_MS = 864e5;

const local = (at: Date): Date => new Date(at.getTime() + OFFSET_MS);

/** Calendar day in Bangkok, YYYY-MM-DD. */
export const bangkokDay = (at: Date | string): string => local(new Date(at)).toISOString().slice(0, 10);

/** Bangkok midnight that starts a YYYY-MM-DD day. */
export const dayStart = (day: string): Date => new Date(Date.parse(`${day}T00:00:00Z`) - OFFSET_MS);

export const addDays = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/** Monday of the week a moment falls in. */
export function mondayOf(at: Date): string {
  const d = local(at);
  return addDays(d.toISOString().slice(0, 10), -((d.getUTCDay() + 6) % 7));
}

/** The last week that has fully ended: what a review covers. */
export const lastCompletedWeek = (now: Date): string => addDays(mondayOf(now), -7);

/** The week to review on schedule now, or null. Open from Monday 06:00 for a day, so a missed beat is still caught up. */
export function scheduledWeek(now: Date): string | null {
  const since = now.getTime() - dayStart(mondayOf(now)).getTime();
  return since >= 6 * 36e5 && since < 30 * 36e5 ? lastCompletedWeek(now) : null;
}

export const quarterOf = (day: string): string => `${day.slice(0, 4)}-Q${Math.ceil(Number(day.slice(5, 7)) / 3)}`;
export const monthOf = (day: string): string => day.slice(0, 7);
export const daysBetween = (from: string | Date, to: string | Date): number => Math.max(0, Math.floor((new Date(to).getTime() - new Date(from).getTime()) / DAY_MS));
