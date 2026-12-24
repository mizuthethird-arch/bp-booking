import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { byIp, createMemoryStore, rateLimit, type DbPool } from '@barpraza/service-kit';
import { expectMatchesOpenApi, startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import request, { type Response } from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTableQrService } from '../src/application/table-qr.service.js';
import { VenueUnavailable } from '../src/infrastructure/venue-client.js';
import { CSRF, ORIGIN, PUBLIC_SITE_URL, startIdentity, testApp, type Identity, type ReadTable } from './helpers.js';

const TABLE = '44444444-4444-4444-8444-444444444444';
const OTHER_TABLE = '55555555-5555-4555-8555-555555555555';
const OTHER_VENUE = '99999999-9999-4999-8999-999999999999';
const TOKEN = /^[0-9a-f]{32}$/;

let mysql: MysqlHandle;
let db: TestDatabase;
let identity: Identity;
const readTable = vi.fn<ReadTable>();

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  identity = await startIdentity();
});
afterAll(async () => {
  await identity.close();
  await db.drop();
  await mysql.stop();
});
beforeEach(async () => {
  await db.pool.query('DELETE FROM table_qr_codes');
  readTable
    .mockReset()
    .mockImplementation((id) => Promise.resolve({ id, label: '4', zone_name: 'Terraza', is_active: true }));
});

const app = () => testApp(identity.auth, db.pool, { readTable });
const service = () => createTableQrService({ pool: db.pool, readTable, publicSiteUrl: PUBLIC_SITE_URL });
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const venueDown = () => readTable.mockRejectedValue(new VenueUnavailable());

async function codes(tableId = TABLE): Promise<RowDataPacket[]> {
  const [rows] = await db.pool.query<RowDataPacket[]>('SELECT * FROM table_qr_codes WHERE table_id = ?', [tableId]);
  return rows;
}
const activeCodes = async (tableId = TABLE) => (await codes(tableId)).filter((row) => row['active'] === 1);

async function rotated(tableId = TABLE): Promise<string> {
  const result = await service().rotate(tableId);
  if (result === 'not_found') throw new Error('the table was not found');
  return result.token;
}

const staffCookie = async (permissions = ['settings.manage'], extra: Record<string, unknown> = {}) =>
  `__Host-bp_s_at=${await identity.signStaff(permissions, extra)}; __Host-bp_csrf=${CSRF}`;
const postQr = (cookie: string, tableId = TABLE) =>
  request(app())
    .post(`/api/v1/tables/${tableId}/qr`)
    .set('Cookie', cookie)
    .set('Origin', ORIGIN)
    .set('X-CSRF-Token', CSRF);
const getQr = (token: string) => request(app()).get(`/api/v1/qr/${token}`);
const getInternal = async (token: string, scope = 'qr.resolve') =>
  request(app())
    .get(`/internal/qr/${token}`)
    .set('Authorization', `Bearer ${await identity.signService(scope)}`);

function expectRefusal(res: Response, status: number, code: string): void {
  expect(res.status).toBe(status);
  expect(res.body).toEqual({ error: { code, message: expect.any(String) } });
}

function expectVenueUnavailable(res: Response): void {
  expectRefusal(res, 503, 'venue_unavailable');
  expect(res.headers['retry-after']).toBe('5');
}

describe('the table QR service', () => {
  it('gives a random 128-bit token once and stores only its hash', async () => {
    const result = await service().rotate(TABLE);
    expect(result).toEqual({
      table_id: TABLE,
      table_label: '4',
      token: expect.stringMatching(TOKEN),
      url: expect.any(String),
    });
    const { token, url } = result as { token: string; url: string };
    expect(url).toBe(`https://public.bp.localhost/carta#mesa=${token}`);
    const [row] = await codes();
    expect(String(row?.['token_hash'])).toBe(sha256(token));
    expect(Object.values(row ?? {}).map(String)).not.toContain(token);
  });

  it('resolves a token to its own table', async () => {
    readTable.mockImplementation((id) =>
      Promise.resolve({ id, label: id === TABLE ? '4' : '7', zone_name: 'Terraza', is_active: true }),
    );
    const mine = await rotated();
    const other = await rotated(OTHER_TABLE);
    expect(mine).not.toBe(other);
    expect(await service().resolve(mine)).toEqual({ table_id: TABLE, table_label: '4', zone_name: 'Terraza' });
    expect(await service().resolve(other)).toEqual({ table_id: OTHER_TABLE, table_label: '7', zone_name: 'Terraza' });
  });

  it('disables the old code when it rotates, and never asks venue about it again', async () => {
    const old = await rotated();
    const fresh = await rotated();
    expect(fresh).not.toBe(old);
    readTable.mockClear();
    venueDown();
    expect(await service().resolve(old)).toBe('rotated');
    expect(readTable).not.toHaveBeenCalled();
    const rows = await codes();
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row['active'] === 0)?.['rotated_at']).toBeInstanceOf(Date);
    expect(rows.find((row) => row['active'] === 1)?.['rotated_at']).toBeNull();
  });

  it('leaves the code of every other table working', async () => {
    const other = await rotated(OTHER_TABLE);
    await rotated();
    await rotated();
    expect(await service().resolve(other)).toMatchObject({ table_id: OTHER_TABLE });
  });

  it.each([
    ['removed', null],
    ['inactive', { id: TABLE, label: '4', zone_name: 'Terraza', is_active: false }],
  ])('makes no code for a %s table, and its old code is not found', async (_name, table) => {
    const token = await rotated();
    readTable.mockResolvedValue(table);
    expect(await service().rotate(TABLE)).toBe('not_found');
    expect(await service().resolve(token)).toBe('not_found');
    expect(await codes()).toHaveLength(1);
    expect(await activeCodes()).toHaveLength(1);
  });

  it('does not find a token nobody made, without asking venue', async () => {
    expect(await service().resolve(randomBytes(16).toString('hex'))).toBe('not_found');
    expect(readTable).not.toHaveBeenCalled();
  });

  it('leaves the old code working when venue fails during a rotation', async () => {
    const token = await rotated();
    readTable.mockRejectedValueOnce(new VenueUnavailable());
    await expect(service().rotate(TABLE)).rejects.toBeInstanceOf(VenueUnavailable);
    expect(await codes()).toHaveLength(1);
    expect(await service().resolve(token)).toMatchObject({ table_id: TABLE });
  });

  it('leaves the old code working when the new one cannot be saved', async () => {
    const token = await rotated();
    const getConnection = async () => {
      const connection = await db.pool.getConnection();
      const query = connection.query.bind(connection);
      vi.spyOn(connection, 'query').mockImplementation(((sql: string, values: unknown[]) =>
        sql.startsWith('INSERT') ? Promise.reject(new Error('disk full')) : query(sql, values)) as never);
      return connection;
    };
    const pool = { getConnection } as unknown as DbPool;
    const failing = createTableQrService({ pool, readTable, publicSiteUrl: PUBLIC_SITE_URL });
    await expect(failing.rotate(TABLE)).rejects.toThrow('disk full');
    vi.restoreAllMocks();
    readTable.mockResolvedValue({ id: TABLE, label: '4', zone_name: 'Terraza', is_active: true });
    expect(await activeCodes()).toHaveLength(1);
    expect(await service().resolve(token)).toMatchObject({ table_id: TABLE });
    expect((await rotated()).length).toBe(32);
  });

  it.each([
    ['the first code', false],
    ['an existing code', true],
  ])('leaves exactly one active code when two rotations of %s meet', async (_name, hasCode) => {
    for (let round = 0; round < 5; round += 1) {
      const tableId = randomUUID();
      if (hasCode) await rotated(tableId);
      const tokens = await Promise.all([rotated(tableId), rotated(tableId)]);
      expect(await activeCodes(tableId)).toHaveLength(1);
      const answers = await Promise.all(tokens.map((token) => service().resolve(token)));
      expect(answers.filter((answer) => answer === 'rotated')).toHaveLength(1);
      expect(answers).toContainEqual({ table_id: tableId, table_label: '4', zone_name: 'Terraza' });
    }
  });
});

describe('POST /tables/:id/qr', () => {
  it('creates the code for a manager and matches the contract', async () => {
    const res = await postQr(await staffCookie());
    expect(res.status).toBe(201);
    expect(res.headers['cache-control']).toBe('no-store');
    expectMatchesOpenApi(res, 'booking', 'postTablesByIdQr');
    expect(res.body).toMatchObject({ table_id: TABLE, table_label: '4' });
    expect((await getQr(res.body.token)).status).toBe(200);
  });

  it('answers 201 to two rotations at once and leaves one code working', async () => {
    const cookie = await staffCookie();
    const answers = await Promise.all([postQr(cookie), postQr(cookie)]);
    expect(answers.map((res) => res.status)).toEqual([201, 201]);
    const reads = await Promise.all(answers.map((res) => getQr(res.body.token)));
    expect(reads.map((res) => res.status).sort()).toEqual([200, 410]);
  });

  it('needs a staff session, not one of a customer', async () => {
    const customer = await identity.signCustomer(randomUUID());
    const cookies = [
      `__Host-bp_csrf=${CSRF}`,
      `__Host-bp_c_at=${customer}; __Host-bp_csrf=${CSRF}`,
      `__Host-bp_s_at=${customer}; __Host-bp_csrf=${CSRF}`,
      `__Host-bp_s_at=forged; __Host-bp_csrf=${CSRF}`,
    ];
    for (const cookie of cookies) expect((await postQr(cookie)).status).toBe(401);
    expect(await codes()).toEqual([]);
  });

  it('needs settings.manage', async () => {
    expectRefusal(await postQr(await staffCookie(['orders.view'])), 403, 'forbidden');
    expect(await codes()).toEqual([]);
  });

  it('needs the CSRF header and an allowed origin', async () => {
    const cookie = await staffCookie();
    const post = () => request(app()).post(`/api/v1/tables/${TABLE}/qr`).set('Cookie', cookie);
    expectRefusal(await post().set('Origin', ORIGIN), 403, 'csrf');
    expectRefusal(await post().set('Origin', ORIGIN).set('X-CSRF-Token', 'other'), 403, 'csrf');
    expectRefusal(await post().set('Origin', 'https://evil.test').set('X-CSRF-Token', CSRF), 403, 'csrf');
    expectRefusal(await post().set('X-CSRF-Token', CSRF), 403, 'csrf');
    expect(await codes()).toEqual([]);
  });

  it('answers 404 to the staff of another venue and keeps the code', async () => {
    const token = await rotated();
    const cookie = await staffCookie(['settings.manage'], { venue_id: OTHER_VENUE });
    expectRefusal(await postQr(cookie), 404, 'not_found');
    expect((await getQr(token)).status).toBe(200);
    expect(await codes()).toHaveLength(1);
  });

  it.each([TABLE, 'nope', encodeURIComponent("' OR 1=1 -- ")])(
    'answers 404 for a table venue does not know: %s',
    async (id) => {
      readTable.mockResolvedValue(null);
      const res = await postQr(await staffCookie(), id);
      expectRefusal(res, 404, 'not_found');
      expect(res.headers['cache-control']).toBe('no-store');
      expectMatchesOpenApi(res, 'booking', 'postTablesByIdQr');
    },
  );

  it('answers 503 while venue is down and the old code still works', async () => {
    const token = await rotated();
    readTable.mockRejectedValueOnce(new VenueUnavailable());
    const res = await postQr(await staffCookie());
    expectVenueUnavailable(res);
    expectMatchesOpenApi(res, 'booking', 'postTablesByIdQr');
    expect((await getQr(token)).status).toBe(200);
  });
});

const readers = [
  { path: '/api/v1/qr/:token', read: getQr, operationId: 'getQrByToken' },
  { path: '/internal/qr/:token', read: getInternal, operationId: 'getInternalQrByToken' },
];

describe.each(readers)('GET $path', ({ read, operationId }) => {
  it('answers the table without its token', async () => {
    const res = await read(await rotated());
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ table_id: TABLE, table_label: '4', zone_name: 'Terraza' });
    expect(res.headers['cache-control']).toBe('no-store');
    expectMatchesOpenApi(res, 'booking', operationId);
  });

  it('answers 410 to a rotated code', async () => {
    const old = await rotated();
    await rotated();
    const res = await read(old);
    expectRefusal(res, 410, 'qr_rotated');
    expect(res.headers['cache-control']).toBe('no-store');
    expectMatchesOpenApi(res, 'booking', operationId);
  });

  it('answers the same 404 to an unknown token, to the stored hash and to a removed table', async () => {
    const token = await rotated();
    const refusals = [await read(randomBytes(16).toString('hex')), await read(sha256(token))];
    readTable.mockResolvedValue(null);
    refusals.push(await read(token));
    for (const res of refusals) {
      expectRefusal(res, 404, 'not_found');
      expect(res.body).toEqual(refusals[0]?.body);
      expect(res.headers['cache-control']).toBe('no-store');
      expectMatchesOpenApi(res, 'booking', operationId);
    }
  });

  it('answers 503 while venue is down', async () => {
    const token = await rotated();
    venueDown();
    const res = await read(token);
    expectVenueUnavailable(res);
    expectMatchesOpenApi(res, 'booking', operationId);
  });
});

describe('a malformed token', () => {
  const malformed = [
    'a',
    'a'.repeat(31),
    'a'.repeat(33),
    'A'.repeat(32),
    'g'.repeat(32),
    `${'a'.repeat(32)}%0A`,
    encodeURIComponent("' OR '1'='1"),
    encodeURIComponent("a' UNION SELECT token_hash -- "),
  ];

  it.each(malformed)('is 404 without touching the database: %s', async (token) => {
    const unused = vi.fn().mockRejectedValue(new Error('the database was asked'));
    const pool = { query: unused, execute: unused, getConnection: unused } as unknown as DbPool;
    const server = testApp(identity.auth, pool, { readTable });
    const service = await identity.signService('qr.resolve');
    expectRefusal(await request(server).get(`/api/v1/qr/${token}`), 404, 'not_found');
    const internal = await request(server).get(`/internal/qr/${token}`).set('Authorization', `Bearer ${service}`);
    expectRefusal(internal, 404, 'not_found');
    expect(unused).not.toHaveBeenCalled();
    expect(readTable).not.toHaveBeenCalled();
  });
});

describe('who may use GET /internal/qr/:token', () => {
  it('needs a service token with qr.resolve', async () => {
    const token = await rotated();
    const path = `/internal/qr/${token}`;
    const staff = await identity.signStaff(['settings.manage']);
    expect((await request(app()).get(path)).status).toBe(401);
    expect((await request(app()).get(path).set('Authorization', `Bearer ${staff}`)).status).toBe(401);
    expectRefusal(await getInternal(token, 'venue.tables'), 403, 'forbidden');
  });

  it('refuses any cookie, also with a good service token', async () => {
    const path = `/internal/qr/${await rotated()}`;
    const bearer = `Bearer ${await identity.signService('qr.resolve')}`;
    for (const cookie of [await staffCookie(), 'a=b']) {
      const res = await request(app()).get(path).set('Authorization', bearer).set('Cookie', cookie);
      expectRefusal(res, 403, 'forbidden');
    }
    const cookieOnly = await request(app())
      .get(path)
      .set('Cookie', await staffCookie());
    expect(cookieOnly.status).toBe(403);
  });
});

describe('the limit of public reads', () => {
  it('stops one address, not another one and not the internal route', async () => {
    const rule = { name: 'qr-read-ip', limit: 1, windowMs: 60_000, key: byIp };
    const server = testApp(identity.auth, db.pool, {
      readTable,
      readLimit: rateLimit(createMemoryStore(), [rule]),
    });
    const token = await rotated();
    const read = (ip: string) => request(server).get(`/api/v1/qr/${token}`).set('X-Forwarded-For', ip);
    expect((await read('10.0.0.1')).status).toBe(200);
    const stopped = await read('10.0.0.1');
    expectRefusal(stopped, 429, 'rate_limited');
    expect(stopped.headers['cache-control']).toBe('no-store');
    expectMatchesOpenApi(stopped, 'booking', 'getQrByToken');
    expect((await read('10.0.0.2')).status).toBe(200);
    const bearer = `Bearer ${await identity.signService('qr.resolve')}`;
    for (let call = 0; call < 2; call += 1) {
      const res = await request(server).get(`/internal/qr/${token}`).set('Authorization', bearer);
      expect(res.status).toBe(200);
    }
  });

  it('also counts guesses, so tokens cannot be tried without end', async () => {
    const rule = { name: 'qr-read-ip', limit: 1, windowMs: 60_000, key: byIp };
    const server = testApp(identity.auth, db.pool, {
      readTable,
      readLimit: rateLimit(createMemoryStore(), [rule]),
    });
    expect((await request(server).get('/api/v1/qr/nope')).status).toBe(404);
    expect((await request(server).get(`/api/v1/qr/${await rotated()}`)).status).toBe(429);
  });
});
