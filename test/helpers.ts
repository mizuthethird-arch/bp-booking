import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAuth, createLogger, type Broker, type DbPool } from '@barpraza/service-kit';
import { BAR_PRAZA_VENUE_ID } from '@barpraza/testing';
import type { Express, RequestHandler } from 'express';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { buildApp } from '../src/app.js';
import { createTableQrService } from '../src/application/table-qr.service.js';
import type { createVenueClient } from '../src/infrastructure/venue-client.js';

export const VENUE_ID = BAR_PRAZA_VENUE_ID;
export const ORIGIN = 'https://bp.localhost';
export const PUBLIC_SITE_URL = 'https://public.bp.localhost';
export const CSRF = 'csrf-token';
export const STAFF_ID = '22222222-2222-4222-8222-222222222222';
const ISSUER = 'https://identity.test';

export type ReadTable = ReturnType<typeof createVenueClient>;

export const broker = {
  channel: () => Promise.resolve({ close: () => Promise.resolve() }),
} as unknown as Broker;

/** A local JWKS server that signs staff, customer and service tokens shaped like the ones identity issues. */
export async function startIdentity() {
  const { privateKey, publicKey } = await generateKeyPair('ES256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'ES256', use: 'sig' };
  const server = createServer((_req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ keys: [jwk] }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  const sign = (audience: string, sub: string, claims: Record<string, unknown>) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: 'ES256', kid: 'k1' })
      .setIssuer(ISSUER)
      .setAudience(audience)
      .setSubject(sub)
      .setIssuedAt()
      .setExpirationTime('10m')
      .sign(privateKey);
  return {
    auth: createAuth({
      jwksUrl: url,
      issuer: ISSUER,
      staffCookie: '__Host-bp_s_at',
      denylist: { has: () => Promise.resolve(false) },
    }),
    signStaff: (permissions: string[], extra: Record<string, unknown> = {}) =>
      sign('staff', STAFF_ID, { venue_id: VENUE_ID, role: 'staff', permissions, ...extra }),
    signCustomer: (sub: string) => sign('customer', sub, {}),
    signService: (scope: string) => sign('service', 'ordering', { scope }),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export type Identity = Awaited<ReturnType<typeof startIdentity>>;

const noLimit: RequestHandler = (_req, _res, next) => next();

/** The app under test, wired like main.ts. */
export function testApp(
  auth: Identity['auth'],
  pool: DbPool,
  readTable: ReadTable,
  readLimit: RequestHandler = noLimit,
): Express {
  return buildApp({
    serviceName: 'bp-booking',
    pool,
    logger: createLogger('silent'),
    broker,
    qr: createTableQrService({ pool, readTable, publicSiteUrl: PUBLIC_SITE_URL }),
    auth,
    csrf: { allowedOrigins: [ORIGIN], cookieName: '__Host-bp_csrf' },
    readLimit,
    venueId: VENUE_ID,
  });
}
