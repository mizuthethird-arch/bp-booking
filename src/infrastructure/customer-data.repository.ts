import type { DbPool } from '@barpraza/service-kit';
import type { RowDataPacket } from 'mysql2/promise';

/** The entries of one customer in the waitlist. Reservations and sign-ups are not linked to an account. */
export async function readCustomerData(pool: DbPool, customerId: string): Promise<Record<string, RowDataPacket[]>> {
  const [waitlist] = await pool.query<RowDataPacket[]>(
    'SELECT contact, channel, locale, notified_at, created_at FROM waitlist_entries WHERE customer_id = ? ORDER BY created_at',
    [customerId],
  );
  return { waitlist };
}
