import { createService, pingBroker, pingDb, type Broker, type createAuth, type DbPool } from '@barpraza/service-kit';
import type { Express } from 'express';
import type { Logger } from 'pino';
import { registerReservationRoutes, type ReservationRouteDeps } from './http/reservations.js';
import { registerRsvpRoutes, type RsvpRouteDeps } from './http/rsvps.js';
import { registerTableQrRoutes, type TableQrRouteDeps } from './http/table-qr.js';
import { unavailableErrors } from './http/unavailable.js';
import { registerWaitlistRoutes, type WaitlistRouteDeps } from './http/waitlist.js';

type RouteDeps = TableQrRouteDeps & ReservationRouteDeps & RsvpRouteDeps & WaitlistRouteDeps;

export interface AppDeps extends Omit<RouteDeps, 'auth'> {
  auth: ReturnType<typeof createAuth>;
  serviceName: string;
  pool: DbPool;
  logger: Logger;
  broker: Broker;
}

/** Builds bp-booking: the health routes of service-kit (/readyz checks MySQL and RabbitMQ), the table QR, the reservations, the event sign-ups and the waitlist. */
export function buildApp(deps: AppDeps): Express {
  return createService({
    serviceName: deps.serviceName,
    logger: deps.logger,
    ping: () => pingDb(deps.pool),
    pingBroker: () => pingBroker(deps.broker),
    routes: (app) => {
      registerTableQrRoutes(app, deps);
      registerReservationRoutes(app, deps);
      registerRsvpRoutes(app, deps);
      registerWaitlistRoutes(app, deps);
      app.use(unavailableErrors);
    },
  });
}
