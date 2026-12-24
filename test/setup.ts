import { startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import request from 'supertest';
import { CSRF, ORIGIN, startIdentity, testApp, type Fakes, type Identity } from './helpers.js';

const TABLES = ['reservations', 'event_rsvps', 'waitlist_entries', 'idempotency_keys', 'outbox'];

/** A migrated database, the test identity and the requests of a guest and of the staff. */
export async function startBooking() {
  const mysql: MysqlHandle = await startMysql();
  const db: TestDatabase = await mysql.createDatabase({ migrationsDir: 'migrations' });
  const identity: Identity = await startIdentity();
  const cookie = async (permissions: string[], extra: Record<string, unknown> = {}) =>
    `__Host-bp_s_at=${await identity.signStaff(permissions, extra)}; __Host-bp_csrf=${CSRF}`;
  return {
    pool: db.pool,
    identity,
    cookie,
    guest: (fakes?: Partial<Fakes>) => request(testApp(identity.auth, db.pool, fakes)),
    /** A staff member with reservations.manage, with the CSRF header and an allowed origin. */
    staff: async (fakes?: Partial<Fakes>) =>
      request.agent(testApp(identity.auth, db.pool, fakes)).set({
        Cookie: await cookie(['reservations.manage']),
        Origin: ORIGIN,
        'X-CSRF-Token': CSRF,
      }),
    clean: async () => {
      for (const table of TABLES) await db.pool.query(`DELETE FROM ${table}`);
    },
    stop: async () => {
      await identity.close();
      await db.drop();
      await mysql.stop();
    },
  };
}

export type Booking = Awaited<ReturnType<typeof startBooking>>;
