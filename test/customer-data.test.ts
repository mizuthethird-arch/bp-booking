import { randomUUID } from 'node:crypto';
import { expectMatchesOpenApi, startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startIdentity, testApp, VENUE_ID, type Identity } from './helpers.js';

const ANA = '55555555-5555-4555-8555-555555555551';
const BEA = '55555555-5555-4555-8555-555555555552';

let mysql: MysqlHandle;
let db: TestDatabase;
let identity: Identity;
let app: ReturnType<typeof testApp>;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  identity = await startIdentity();
  app = testApp(identity.auth, db.pool);
});
afterAll(async () => {
  await identity.close();
  await db.drop();
  await mysql.stop();
});

const insert = (table: string, row: object) => db.pool.query(`INSERT INTO ${table} SET ?`, [row]);

const read = async (customerId: string, scope = 'customers.data') =>
  request(app)
    .get(`/internal/customers/${customerId}/data`)
    .set('Authorization', `Bearer ${await identity.signService(scope)}`);

describe('the data of a customer in booking', () => {
  it('answers the waitlist entries of that customer only', async () => {
    await insert('waitlist_entries', {
      id: randomUUID(),
      venue_id: VENUE_ID,
      customer_id: ANA,
      contact: 'ana@example.com',
      channel: 'email',
      locale: 'gl',
      created_at: new Date('2026-12-20T12:00:00.000Z'),
    });
    const res = await read(ANA);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expectMatchesOpenApi(res, 'booking', 'getInternalCustomersByIdData');
    expect(res.body).toEqual({
      waitlist: [
        {
          contact: 'ana@example.com',
          channel: 'email',
          locale: 'gl',
          notified_at: null,
          created_at: '2026-12-20T12:00:00.000Z',
        },
      ],
    });
    expect((await read(BEA)).body).toEqual({ waitlist: [] });
  });

  it('is only for a service token with customers.data', async () => {
    expect((await read(ANA, 'orders.history')).status).toBe(403);
    expect((await request(app).get(`/internal/customers/${ANA}/data`)).status).toBe(401);
  });
});
