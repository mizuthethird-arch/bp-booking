import type { DbPool } from '@barpraza/service-kit';

/** Deletes the personal data that is no longer needed. */
export async function deleteOld(pool: DbPool, limits: { reservationsBefore: Date; othersBefore: Date }): Promise<void> {
  await pool.query('DELETE FROM reservations WHERE starts_at < ?', [limits.reservationsBefore]);
  await pool.query('DELETE FROM event_rsvps WHERE event_starts_at < ?', [limits.othersBefore]);
  await pool.query('DELETE FROM waitlist_entries WHERE created_at < ?', [limits.othersBefore]);
  await pool.query('DELETE FROM idempotency_keys WHERE expires_at < NOW(3)');
}
