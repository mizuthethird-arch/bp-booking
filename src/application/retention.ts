import type { DbPool } from '@barpraza/service-kit';
import { deleteOld } from '../infrastructure/retention.repository.js';

const DAY_MS = 24 * 60 * 60_000;
const RESERVATION_DAYS = 90;
const OTHER_DAYS = 30;

/** Reservations are kept 90 days after their date; event sign-ups and the waitlist 30 days. */
export function forgetOldData(pool: DbPool, now = new Date()): Promise<void> {
  const daysAgo = (days: number): Date => new Date(now.getTime() - days * DAY_MS);
  return deleteOld(pool, { reservationsBefore: daysAgo(RESERVATION_DAYS), othersBefore: daysAgo(OTHER_DAYS) });
}
