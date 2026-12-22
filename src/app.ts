import { createService, pingBroker, pingDb, type Broker, type DbPool } from '@barpraza/service-kit';
import type { Express } from 'express';
import type { Logger } from 'pino';
import { registerTableQrRoutes, type TableQrRouteDeps } from './http/table-qr.js';

export interface AppDeps extends TableQrRouteDeps {
  serviceName: string;
  pool: DbPool;
  logger: Logger;
  broker: Broker;
}

/** Builds bp-booking: the health routes of service-kit (/readyz checks MySQL and RabbitMQ) and the table QR routes. */
export function buildApp(deps: AppDeps): Express {
  return createService({
    serviceName: deps.serviceName,
    logger: deps.logger,
    ping: () => pingDb(deps.pool),
    pingBroker: () => pingBroker(deps.broker),
    routes: (app) => {
      registerTableQrRoutes(app, deps);
    },
  });
}
