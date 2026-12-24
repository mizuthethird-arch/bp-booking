import { businessDate, madridInstant, shiftDate } from './clock.js';

export interface Shift {
  opens_at: string;
  closes_at: string;
}

export interface OpeningRules {
  week: { weekday: number; shifts: Shift[] }[];
  closures: { date: string; shifts: Shift[] }[];
}

const SLOT_MS = 30 * 60_000;
const LAST_SLOT_BEFORE_CLOSE_MS = 60 * 60_000;

const weekdayOf = (date: string): number => new Date(date).getUTCDay() || 7;

/** The opening times of a day. A closure replaces the normal shifts; a shift that closes before it opens ends the next day. */
function openRanges(rules: OpeningRules, date: string): { from: Date; to: Date }[] {
  const day =
    rules.closures.find((closure) => closure.date === date) ??
    rules.week.find((entry) => entry.weekday === weekdayOf(date));
  return (day?.shifts ?? []).map(({ opens_at, closes_at }) => ({
    from: madridInstant(date, opens_at),
    to: madridInstant(closes_at <= opens_at ? shiftDate(date, 1) : date, closes_at),
  }));
}

/** Every half hour a table can be booked on a day. The last one is an hour before closing. */
export function slotsOf(rules: OpeningRules, date: string): Date[] {
  return openRanges(rules, date).flatMap(({ from, to }) => {
    const slots: Date[] = [];
    for (let at = from.getTime(); at <= to.getTime() - LAST_SLOT_BEFORE_CLOSE_MS; at += SLOT_MS) {
      slots.push(new Date(at));
    }
    return slots;
  });
}

export const isOpenAt = (rules: OpeningRules, at: Date): boolean =>
  openRanges(rules, businessDate(at)).some(({ from, to }) => at >= from && at < to);
