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
import { createReservationsService } from './application/reservations.service.js';
import { forgetOldData } from './application/retention.js';
import { createRsvpsService } from './application/rsvps.service.js';
import { createTableQrService } from './application/table-qr.service.js';
import { createWaitlistService } from './application/waitlist.service.js';
import { loadBookingConfig } from './config.js';
import { consumeBookingEvents } from './consumers/booking.consumer.js';
import { createContentClient } from './infrastructure/content-client.js';
import { createNotifyClient } from './infrastructure/notify-client.js';
import { createVenueClient } from './infrastructure/venue-client.js';
import { startWorker } from './infrastructure/worker.js';

const NOTICES_EVERY_MS = 10_000;
const CHECKS_EVERY_MS = 60_000;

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
  customerCookie: config.CUSTOMER_COOKIE,
  denylist: createSessionDenylist(valkey),
  identityUrl: config.IDENTITY_URL,
  clientId: 'booking',
  clientSecret: config.SERVICE_CLIENT_SECRET,
});
const relay = createRelay({ pool, broker, onError: (error) => logger.error({ err: error }, 'outbox relay failed') });
relay.start();
const { getServiceToken } = auth;
const venue = createVenueClient({ venueUrl: config.VENUE_URL, getServiceToken });
const send = createNotifyClient({ notifyUrl: config.NOTIFY_URL, getServiceToken });
const common = { pool, venueId: config.VENUE_ID };
const reservations = createReservationsService({
  ...common,
  readRules: venue.readRules,
  send,
  capacity: config.RESERVATION_CAPACITY,
});
const waitlist = createWaitlistService({
  ...common,
  takesOrders: venue.takesOrders,
  send,
  publicSiteUrl: config.PUBLIC_SITE_URL,
});
const events = await consumeBookingEvents({
  broker,
  pool,
  waitlist,
  onError: (error) => logger.error({ err: error }, 'event failed'),
});
const limits = createValkeyStore(valkey);

const server = buildApp({
  serviceName: config.SERVICE_NAME,
  pool,
  logger,
  broker,
  qr: createTableQrService({
    pool,
    readTable: venue.readTable,
    publicSiteUrl: config.PUBLIC_SITE_URL,
  }),
  reservations,
  rsvps: createRsvpsService({ ...common, readEvent: createContentClient(config.CONTENT_URL) }),
  waitlist,
  auth,
  csrf: { allowedOrigins: config.CSRF_ALLOWED_ORIGINS, cookieName: config.CSRF_COOKIE },
  readLimit: rateLimit(limits, [
    { name: 'qr-read-ip', limit: config.QR_READS_PER_IP_PER_MINUTE, windowMs: 60_000, key: byIp },
  ]),
  writeLimit: rateLimit(limits, [
    { name: 'booking-write-ip', limit: config.BOOKING_WRITES_PER_IP_PER_MINUTE, windowMs: 60_000, key: byIp },
  ]),
  venueId: config.VENUE_ID,
}).listen(config.PORT, () => {
  logger.info({ port: config.PORT }, 'listening');
});
const onWorkerError = (error: unknown): void => logger.error({ err: error }, 'background work failed');
const notices = startWorker([reservations.sendDue], NOTICES_EVERY_MS, onWorkerError);
const checks = startWorker([waitlist.notifyIfOpen, () => forgetOldData(pool)], CHECKS_EVERY_MS, onWorkerError);
listenForShutdown({
  server,
  pool,
  logger,
  consumers: [
    notices,
    checks,
    events,
    relay,
    { stop: () => broker.close() },
    { stop: async () => valkey.disconnect() },
  ],
});
