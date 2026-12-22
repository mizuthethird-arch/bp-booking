import { createService, pingBroker, pingDb, type Broker, type DbPool } from '@barpraza/service-kit';
import type { Express } from 'express';
import type { Logger } from 'pino';

export interface AppDeps {
  serviceName: string;
  pool: DbPool;
  logger: Logger;
  broker: Broker;
}

/** Builds bp-booking: the health routes of service-kit (/readyz checks MySQL and RabbitMQ). */
export function buildApp(deps: AppDeps): Express {
  return createService({
    serviceName: deps.serviceName,
    logger: deps.logger,
    ping: () => pingDb(deps.pool),
    pingBroker: () => pingBroker(deps.broker),
  });
}
