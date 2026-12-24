import { randomUUID } from 'node:crypto';
import { createBroker, type Broker, type Consumer } from '@barpraza/service-kit';
import { startMysql, startRabbit, type MysqlHandle, type RabbitHandle, type TestDatabase } from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetOldData } from '../src/application/retention.js';
import { BOOKING_BINDINGS, BOOKING_QUEUE, consumeBookingEvents } from '../src/consumers/booking.consumer.js';
import { NOW } from './fixtures.js';
import { VENUE_ID } from './helpers.js';

const ANA = '55555555-5555-4555-8555-555555555551';
const BEA = '55555555-5555-4555-8555-555555555552';

let mysql: MysqlHandle;
let rabbit: RabbitHandle;
let db: TestDatabase;
let broker: Broker;
let consumer: Consumer;
const notifyIfOpen = vi.fn(() => Promise.resolve());
const onError = vi.fn();

beforeAll(async () => {
  mysql = await startMysql();
  rabbit = await startRabbit();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  broker = createBroker(rabbit.url, { declareExchanges: true });
  consumer = await consumeBookingEvents({ broker, pool: db.pool, waitlist: { notifyIfOpen }, onError });
});
afterAll(async () => {
  await consumer.stop();
  await broker.close();
  await rabbit.stop();
  await db.drop();
  await mysql.stop();
});
beforeEach(async () => {
  notifyIfOpen.mockClear();
  await db.pool.query('DELETE FROM waitlist_entries');
});

async function publish(type: string, producer: string, data: object): Promise<void> {
  const event = {
    id: randomUUID(),
    type,
    occurred_at: new Date().toISOString(),
    producer,
    venue_id: VENUE_ID,
    data,
  };
  const channel = await broker.confirmChannel();
  channel.publish('bp.events', type, Buffer.from(JSON.stringify(event)), {
    persistent: true,
    messageId: event.id,
    contentType: 'application/json',
  });
  await channel.waitForConfirms();
  await channel.close();
}

const wait = (customer_id: string, created_at = NOW) =>
  db.pool.query('INSERT INTO waitlist_entries SET ?', [
    { id: randomUUID(), venue_id: VENUE_ID, customer_id, channel: 'push', locale: 'es', created_at },
  ]);

async function waiting(): Promise<string[]> {
  const [rows] = await db.pool.query<RowDataPacket[]>('SELECT customer_id FROM waitlist_entries');
  return rows.map((row) => String(row['customer_id']));
}

describe('the booking.events consumer', () => {
  it('listens to the status of the venue and to erasures on its own queue', () => {
    expect(BOOKING_QUEUE).toBe('booking.events');
    expect(BOOKING_BINDINGS).toEqual(['venue.status', 'customer.erasure_requested']);
  });

  it('checks the waitlist when the status of the venue changes', async () => {
    const data = { venue_id: VENUE_ID, accepting_orders: true, paused_until: null, reason: null };
    await publish('venue.status', 'venue', data);
    await vi.waitFor(() => expect(notifyIfOpen).toHaveBeenCalledOnce(), 10_000);
  });

  it('forgets a customer who asks for it, and nobody else', async () => {
    await wait(ANA);
    await wait(BEA);
    const request = { request_id: randomUUID(), due_at: new Date().toISOString(), order_ids: [] };
    await publish('customer.erasure_requested', 'customers', { ...request, customer_id: null });
    await publish('customer.erasure_requested', 'customers', { ...request, customer_id: ANA });
    await vi.waitFor(async () => expect(await waiting()).toEqual([BEA]), 10_000);
    const [replies] = await db.pool.query<RowDataPacket[]>("SELECT payload FROM outbox WHERE type = 'erasure.done'");
    expect(replies.map((row) => (row['payload'] as { data: object }).data)).toEqual(
      Array(2).fill({ request_id: request.request_id, service: 'booking' }),
    );
    expect(onError).not.toHaveBeenCalled();
  });
});

describe('forgetOldData', () => {
  const daysAgo = (days: number) => new Date(NOW.getTime() - days * 24 * 60 * 60_000);
  const reserve = (starts_at: Date) =>
    db.pool.query('INSERT INTO reservations SET ?', [
      {
        id: randomUUID(),
        venue_id: VENUE_ID,
        status: 'seated',
        name: 'Ana',
        party_size: 2,
        starts_at,
        zone: 'any',
        source: 'web',
        locale: 'es',
        sends_sms: true,
        created_at: starts_at,
      },
    ]);
  const signUp = (event_starts_at: Date) =>
    db.pool.query('INSERT INTO event_rsvps SET ?', [
      {
        id: randomUUID(),
        venue_id: VENUE_ID,
        event_id: randomUUID(),
        event_starts_at,
        name: 'Ana',
        party_size: 2,
        created_at: event_starts_at,
      },
    ]);

  it('deletes reservations after 90 days, sign-ups and the waitlist after 30, and old answers', async () => {
    for (const days of [89, 91]) await reserve(daysAgo(days));
    for (const days of [29, 31]) await signUp(daysAgo(days));
    for (const [customer, days] of [[ANA, 31] as const, [BEA, 29] as const]) await wait(customer, daysAgo(days));
    await db.pool.query(
      `INSERT INTO idempotency_keys (\`key\`, scope, request_hash, expires_at)
       VALUES ('old', 's', 'h', NOW(3) - INTERVAL 1 HOUR), ('new', 's', 'h', NOW(3) + INTERVAL 1 HOUR)`,
    );
    await forgetOldData(db.pool, NOW);
    const count = async (table: string) => {
      const [rows] = await db.pool.query<RowDataPacket[]>(`SELECT COUNT(*) AS total FROM ${table}`);
      return Number(rows[0]?.['total']);
    };
    expect([await count('reservations'), await count('event_rsvps'), await count('idempotency_keys')]).toEqual([
      1, 1, 1,
    ]);
    expect(await waiting()).toEqual([BEA]);
  });
});
