import type { DbPool } from '@barpraza/service-kit';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import type { Seating } from '../domain/capacity.js';

export type ReservationStatus = 'pending' | 'confirmed' | 'seated' | 'no_show' | 'cancelled';
export type Notice = 'confirmed' | 'cancelled';

export interface ReservationRow {
  id: string;
  venue_id: string;
  status: ReservationStatus;
  name: string;
  phone: string | null;
  party_size: number;
  starts_at: Date;
  zone: 'inside' | 'terrace' | 'any';
  table_label: string | null;
  note: string | null;
  source: 'web' | 'phone' | 'whatsapp' | 'walk_in';
  locale: 'es' | 'gl';
  sends_sms: boolean;
  notice: Notice | null;
  notice_attempts: number;
  created_at: Date;
}

const COLUMNS =
  'id, venue_id, status, name, phone, party_size, starts_at, zone, table_label, note, source, locale, sends_sms, notice, notice_attempts, created_at';

const toReservation = (row: RowDataPacket): ReservationRow =>
  ({ ...row, sends_sms: row['sends_sms'] === 1 }) as unknown as ReservationRow;

export async function insertReservation(tx: PoolConnection, row: ReservationRow): Promise<void> {
  await tx.query('INSERT INTO reservations SET ?', [row]);
}

export async function lockReservation(tx: PoolConnection, venueId: string, id: string): Promise<ReservationRow | null> {
  const [rows] = await tx.query<RowDataPacket[]>(
    `SELECT ${COLUMNS} FROM reservations WHERE id = ? AND venue_id = ? FOR UPDATE`,
    [id, venueId],
  );
  return rows[0] === undefined ? null : toReservation(rows[0]);
}

export async function updateReservation(tx: PoolConnection, row: ReservationRow): Promise<void> {
  const { id, status, starts_at, party_size, table_label, notice, notice_attempts } = row;
  await tx.query('UPDATE reservations SET ?, notice_after = NULL WHERE id = ?', [
    { status, starts_at, party_size, table_label, notice, notice_attempts },
    id,
  ]);
}

/** The reservations of a time range, by time. */
export async function listReservations(
  db: DbPool | PoolConnection,
  venueId: string,
  from: Date,
  to: Date,
): Promise<ReservationRow[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT ${COLUMNS} FROM reservations WHERE venue_id = ? AND starts_at >= ? AND starts_at < ? ORDER BY starts_at, created_at`,
    [venueId, from, to],
  );
  return rows.map(toReservation);
}

/** The groups that take a place in a time range. */
export async function listSeatings(
  db: DbPool | PoolConnection,
  venueId: string,
  from: Date,
  to: Date,
): Promise<Seating[]> {
  const rows = await listReservations(db, venueId, from, to);
  return rows.filter(({ status }) => status !== 'cancelled' && status !== 'no_show');
}

/** How many reservations were seated and how many never came, since a date. */
export async function countArrivals(
  pool: DbPool,
  venueId: string,
  since: Date,
): Promise<{ seated: number; no_show: number }> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT COALESCE(SUM(status = 'seated'), 0) AS seated, COALESCE(SUM(status = 'no_show'), 0) AS no_show
     FROM reservations WHERE venue_id = ? AND starts_at >= ?`,
    [venueId, since],
  );
  return { seated: Number(rows[0]?.['seated']), no_show: Number(rows[0]?.['no_show']) };
}

/** Takes the messages that are due and hides them until `retryAt`, so no other worker sends them too. */
export async function claimNotices(
  tx: PoolConnection,
  now: Date,
  retryAt: Date,
  maxAttempts: number,
): Promise<ReservationRow[]> {
  const [rows] = await tx.query<RowDataPacket[]>(
    `SELECT ${COLUMNS} FROM reservations
     WHERE notice IS NOT NULL AND notice_attempts < ? AND (notice_after IS NULL OR notice_after <= ?)
     ORDER BY created_at LIMIT 50 FOR UPDATE SKIP LOCKED`,
    [maxAttempts, now],
  );
  if (rows.length > 0) {
    await tx.query('UPDATE reservations SET notice_after = ?, notice_attempts = notice_attempts + 1 WHERE id IN (?)', [
      retryAt,
      rows.map((row) => row['id'] as string),
    ]);
  }
  return rows.map(toReservation);
}

/** Closes a message, unless the reservation changed while it was being sent. */
export async function closeNotice(pool: DbPool, id: string, retryAt: Date): Promise<void> {
  await pool.query('UPDATE reservations SET notice = NULL WHERE id = ? AND notice_after = ?', [id, retryAt]);
}
