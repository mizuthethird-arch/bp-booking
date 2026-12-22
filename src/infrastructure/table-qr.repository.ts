import { randomUUID } from 'node:crypto';
import type { DbPool } from '@barpraza/service-kit';
import type { RowDataPacket } from 'mysql2/promise';

const LOCK_SECONDS = 5;

export async function findCode(pool: DbPool, hash: string): Promise<{ tableId: string; active: boolean } | null> {
  const [rows] = await pool.query<RowDataPacket[]>('SELECT table_id, active FROM table_qr_codes WHERE token_hash = ?', [
    hash,
  ]);
  const row = rows[0];
  return row === undefined ? null : { tableId: String(row['table_id']), active: row['active'] === 1 };
}

/** Makes a code the only active one of its table. A lock per table keeps two rotations from meeting. */
export async function replaceCode(pool: DbPool, tableId: string, hash: string): Promise<void> {
  const connection = await pool.getConnection();
  const lock = `table-qr:${tableId}`;
  try {
    await connection.query('SELECT GET_LOCK(?, ?)', [lock, LOCK_SECONDS]);
    await connection.beginTransaction();
    await connection.query(
      'UPDATE table_qr_codes SET active = 0, rotated_at = NOW(3) WHERE table_id = ? AND active = 1',
      [tableId],
    );
    await connection.query('INSERT INTO table_qr_codes (id, table_id, token_hash) VALUES (?, ?, ?)', [
      randomUUID(),
      tableId,
      hash,
    ]);
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    await connection.query('SELECT RELEASE_LOCK(?)', [lock]);
    connection.release();
  }
}
