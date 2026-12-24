const TIME_ZONE = 'Europe/Madrid';
const DAY_STARTS_AT_HOUR = 5;
const HOUR_MS = 3_600_000;

const formatter = new Intl.DateTimeFormat('sv-SE', { timeZone: TIME_ZONE, dateStyle: 'short', timeStyle: 'medium' });

/** The date (YYYY-MM-DD) and time (HH:MM) of an instant in Madrid. */
export function madridClock(at: Date): { date: string; time: string } {
  const [date = '', time = ''] = formatter.format(at).split(' ');
  return { date, time: time.slice(0, 5) };
}

const offsetMs = (at: Date): number => Date.parse(`${formatter.format(at).replace(' ', 'T')}Z`) - at.getTime();

/** The instant of a date and time in Madrid. */
export function madridInstant(date: string, time: string): Date {
  const wall = Date.parse(`${date}T${time}:00Z`);
  const guess = new Date(wall - offsetMs(new Date(wall)));
  return new Date(wall - offsetMs(guess));
}

export function shiftDate(date: string, days: number): string {
  return new Date(Date.parse(date) + days * 24 * HOUR_MS).toISOString().slice(0, 10);
}

/** The day a night belongs to: until 05:00 it is still the day before. */
export const businessDate = (at: Date): string =>
  madridClock(new Date(at.getTime() - DAY_STARTS_AT_HOUR * HOUR_MS)).date;

/** The first instant of a business day and of the next one. */
export function businessDay(date: string): { from: Date; to: Date } {
  const start = `0${String(DAY_STARTS_AT_HOUR)}:00`;
  return { from: madridInstant(date, start), to: madridInstant(shiftDate(date, 1), start) };
}

/** The seven dates of the week of a date, Monday first. */
export function weekOf(date: string): string[] {
  const daysSinceMonday = (new Date(date).getUTCDay() + 6) % 7;
  return Array.from({ length: 7 }, (_, index) => shiftDate(date, index - daysSinceMonday));
}
