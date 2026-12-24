import { randomBytes, randomUUID } from 'node:crypto';
import { migrateDown, runMigrations } from '@barpraza/service-kit';
import { startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let mysql: MysqlHandle;
let db: TestDatabase;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase();
});
afterAll(async () => {
  await db.drop();
  await mysql.stop();
});

async function schema(): Promise<string[]> {
  const [tables] = await db.pool.query<RowDataPacket[]>('SHOW TABLES');
  const names = tables.map((row) => String(Object.values(row)[0])).filter((name) => name !== 'schema_migrations');
  const shows: string[] = [];
  for (const name of names.sort()) {
    const [rows] = await db.pool.query<RowDataPacket[]>(`SHOW CREATE TABLE \`${name}\``);
    shows.push(String(rows[0]?.['Create Table']));
  }
  return shows;
}

describe('migrations', () => {
  it('creates the outbox, inbox and idempotency_keys tables', async () => {
    await runMigrations(db.pool, 'migrations');
    const [tables] = await db.pool.query<RowDataPacket[]>('SHOW TABLES');
    const names = tables.map((row) => String(Object.values(row)[0]));
    expect(names).toEqual(expect.arrayContaining(['outbox', 'inbox', 'idempotency_keys']));
  });

  it('gives outbox and inbox the columns that service-kit reads and writes', async () => {
    const columns = async (table: string): Promise<string[]> => {
      const [rows] = await db.pool.query<RowDataPacket[]>(`SHOW COLUMNS FROM \`${table}\``);
      return rows.map((row) => String(row['Field']));
    };
    expect(await columns('outbox')).toEqual(['id', 'type', 'payload', 'occurred_at', 'published_at', 'attempts']);
    expect(await columns('inbox')).toEqual(['message_id', 'received_at']);
  });

  it('gives idempotency_keys the columns that idempotent() reads and writes', async () => {
    const [rows] = await db.pool.query<RowDataPacket[]>('SHOW COLUMNS FROM idempotency_keys');
    expect(rows.map((row) => String(row['Field']))).toEqual(['key', 'scope', 'request_hash', 'response', 'expires_at']);
  });

  it('gives table_qr_codes its columns, with the hash and never the token', async () => {
    const [rows] = await db.pool.query<RowDataPacket[]>('SHOW COLUMNS FROM table_qr_codes');
    const names = rows.map((row) => String(row['Field']));
    expect(names).toEqual(
      expect.arrayContaining(['id', 'table_id', 'token_hash', 'active', 'rotated_at', 'created_at']),
    );
    expect(names).not.toContain('token');
  });

  it('allows one active code per table and any number of old ones, and never the same hash twice', async () => {
    const insert = (tableId: string, active: number, hash = randomBytes(32).toString('hex')) =>
      db.pool.query(
        'INSERT INTO table_qr_codes (id, table_id, token_hash, active, created_at) VALUES (?, ?, ?, ?, NOW(3))',
        [randomUUID(), tableId, hash, active],
      );
    const table = randomUUID();
    const hash = randomBytes(32).toString('hex');
    await insert(table, 0);
    await insert(table, 0);
    await insert(table, 1, hash);
    await insert(randomUUID(), 1);
    await expect(insert(table, 1)).rejects.toMatchObject({ code: 'ER_DUP_ENTRY' });
    await expect(insert(randomUUID(), 0, hash)).rejects.toMatchObject({ code: 'ER_DUP_ENTRY' });
  });

  it('gives the same schema after up, down and up', async () => {
    const first = await schema();
    await migrateDown(db.pool, 4, 'migrations');
    expect(await schema()).toEqual([]);
    await runMigrations(db.pool, 'migrations');
    expect(await schema()).toEqual(first);
  });
});
