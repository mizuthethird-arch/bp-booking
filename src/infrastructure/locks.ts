import type { PoolConnection } from 'mysql2/promise';

/** Holds a name until the transaction ends, so two requests for the same place are counted one after the other. */
export async function lockName(tx: PoolConnection, name: string): Promise<void> {
  await tx.query('INSERT INTO booking_locks (name) VALUES (?) ON DUPLICATE KEY UPDATE name = name', [name]);
}
