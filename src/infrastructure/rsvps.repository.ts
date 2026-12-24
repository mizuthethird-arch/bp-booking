import type { DbPool } from '@barpraza/service-kit';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';

export interface RsvpRow {
  id: string;
  venue_id: string;
  event_id: string;
  event_starts_at: Date;
  name: string;
  party_size: number;
  created_at: Date;
}

export async function insertRsvp(tx: PoolConnection, row: RsvpRow): Promise<void> {
  await tx.query('INSERT INTO event_rsvps SET ?', [row]);
}

export async function deleteRsvp(pool: DbPool, eventId: string, id: string): Promise<void> {
  await pool.query('DELETE FROM event_rsvps WHERE id = ? AND event_id = ?', [id, eventId]);
}

export async function countGoing(db: DbPool | PoolConnection, eventId: string): Promise<number> {
  const [rows] = await db.query<RowDataPacket[]>(
    'SELECT COALESCE(SUM(party_size), 0) AS going FROM event_rsvps WHERE event_id = ?',
    [eventId],
  );
  return Number(rows[0]?.['going']);
}

export async function listRsvps(pool: DbPool, venueId: string, eventId: string): Promise<RsvpRow[]> {
  const [rows] = await pool.query<RowDataPacket[]>(
    'SELECT * FROM event_rsvps WHERE venue_id = ? AND event_id = ? ORDER BY created_at DESC, id',
    [venueId, eventId],
  );
  return rows as unknown as RsvpRow[];
}
