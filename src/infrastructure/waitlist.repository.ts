import type { DbPool } from '@barpraza/service-kit';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';

export interface WaitlistRow {
  id: string;
  venue_id: string;
  customer_id: string | null;
  contact: string | null;
  channel: 'push' | 'sms' | 'email';
  locale: 'es' | 'gl';
  notified_at: Date | null;
  created_at: Date;
}

const NOTIFIED_SHOWN = 50;
export const MAX_NOTICE_ATTEMPTS = 3;
const WAITS = `notified_at IS NULL AND attempts < ${String(MAX_NOTICE_ATTEMPTS)}`;

export async function insertEntry(tx: PoolConnection, row: WaitlistRow): Promise<void> {
  await tx.query('INSERT INTO waitlist_entries SET ?', [row]);
}

/** The open entry of the same customer, or of the same contact without a customer. */
export async function findWaiting(
  tx: PoolConnection,
  entry: Pick<WaitlistRow, 'venue_id' | 'customer_id' | 'contact'>,
): Promise<WaitlistRow | null> {
  const [rows] = await tx.query<RowDataPacket[]>(
    `SELECT * FROM waitlist_entries
     WHERE venue_id = ? AND customer_id <=> ? AND (customer_id IS NOT NULL OR contact = ?) AND ${WAITS}`,
    [entry.venue_id, entry.customer_id, entry.contact],
  );
  return (rows[0] as WaitlistRow | undefined) ?? null;
}

export async function countWaiting(pool: DbPool, venueId: string): Promise<number> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS waiting FROM waitlist_entries WHERE venue_id = ? AND ${WAITS}`,
    [venueId],
  );
  return Number(rows[0]?.['waiting']);
}

/** Those who wait, oldest first, then the last ones notified. */
export async function listEntries(pool: DbPool, venueId: string): Promise<WaitlistRow[]> {
  const [waiting] = await pool.query<RowDataPacket[]>(
    `SELECT * FROM waitlist_entries WHERE venue_id = ? AND ${WAITS} ORDER BY created_at, id`,
    [venueId],
  );
  const [notified] = await pool.query<RowDataPacket[]>(
    'SELECT * FROM waitlist_entries WHERE venue_id = ? AND notified_at IS NOT NULL ORDER BY notified_at DESC, id LIMIT ?',
    [venueId, NOTIFIED_SHOWN],
  );
  return [...waiting, ...notified] as WaitlistRow[];
}

/** Takes everyone who waits and hides them until `retryAt`, so nobody gets two notices. */
export async function claimWaiting(
  tx: PoolConnection,
  venueId: string,
  now: Date,
  retryAt: Date,
): Promise<WaitlistRow[]> {
  const [rows] = await tx.query<RowDataPacket[]>(
    `SELECT * FROM waitlist_entries
     WHERE venue_id = ? AND ${WAITS} AND (notify_after IS NULL OR notify_after <= ?)
     ORDER BY created_at, id FOR UPDATE SKIP LOCKED`,
    [venueId, now],
  );
  if (rows.length > 0) {
    await tx.query('UPDATE waitlist_entries SET notify_after = ?, attempts = attempts + 1 WHERE id IN (?)', [
      retryAt,
      rows.map((row) => row['id'] as string),
    ]);
  }
  return rows as unknown as WaitlistRow[];
}

export async function markNotified(pool: DbPool, id: string, at: Date): Promise<void> {
  await pool.query('UPDATE waitlist_entries SET notified_at = ? WHERE id = ?', [at, id]);
}

export async function deleteCustomerEntries(tx: PoolConnection, customerId: string): Promise<void> {
  await tx.query('DELETE FROM waitlist_entries WHERE customer_id = ?', [customerId]);
}
