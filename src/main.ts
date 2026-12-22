import {
  byIp,
  createAuth,
  createBroker,
  createLogger,
  createPool,
  createRelay,
  createSessionDenylist,
  createValkeyStore,
  listenForShutdown,
  rateLimit,
} from '@barpraza/service-kit';
import { Redis } from 'ioredis';
import { buildApp } from './app.js';
import { createTableQrService } from './application/table-qr.service.js';
import { loadBookingConfig } from './config.js';
import { createVenueClient } from './infrastructure/venue-client.js';

const config = loadBookingConfig();
const logger = createLogger(config.LOG_LEVEL);
const pool = createPool(config);
const broker = createBroker(config.RABBITMQ_URL);
const valkey = new Redis(config.VALKEY_URL, { maxRetriesPerRequest: 1 });
valkey.on('error', (error) => logger.error({ err: error }, 'valkey failed'));
const auth = createAuth({
  jwksUrl: config.JWKS_URL,
  issuer: config.JWT_ISSUER,
  staffCookie: config.STAFF_COOKIE,
  denylist: createSessionDenylist(valkey),
  identityUrl: config.IDENTITY_URL,
  clientId: 'booking',
  clientSecret: config.SERVICE_CLIENT_SECRET,
});
const relay = createRelay({ pool, broker, onError: (error) => logger.error({ err: error }, 'outbox relay failed') });
relay.start();

const server = buildApp({
  serviceName: config.SERVICE_NAME,
  pool,
  logger,
  broker,
  qr: createTableQrService({
    pool,
    readTable: createVenueClient({ venueUrl: config.VENUE_URL, getServiceToken: auth.getServiceToken }),
    publicSiteUrl: config.PUBLIC_SITE_URL,
  }),
  auth,
  csrf: { allowedOrigins: config.CSRF_ALLOWED_ORIGINS, cookieName: config.CSRF_COOKIE },
  readLimit: rateLimit(createValkeyStore(valkey), [
    { name: 'qr-read-ip', limit: config.QR_READS_PER_IP_PER_MINUTE, windowMs: 60_000, key: byIp },
  ]),
  venueId: config.VENUE_ID,
}).listen(config.PORT, () => {
  logger.info({ port: config.PORT }, 'listening');
});
listenForShutdown({
  server,
  pool,
  logger,
  consumers: [relay, { stop: () => broker.close() }, { stop: async () => valkey.disconnect() }],
});
