import { createLogger, type Broker, type DbPool } from '@barpraza/service-kit';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';

const app = (query: () => Promise<unknown>) =>
  buildApp({
    serviceName: 'bp-booking',
    logger: createLogger('silent'),
    pool: { query } as unknown as DbPool,
    broker: { channel: () => Promise.resolve({ close: () => Promise.resolve() }) } as unknown as Broker,
  });

describe('/readyz', () => {
  it('is ok when the database and the broker answer', async () => {
    expect((await request(app(() => Promise.resolve([[]]))).get('/readyz')).status).toBe(200);
  });

  it('is 503 when the database is down', async () => {
    expect((await request(app(() => Promise.reject(new Error('down')))).get('/readyz')).status).toBe(503);
  });
});
