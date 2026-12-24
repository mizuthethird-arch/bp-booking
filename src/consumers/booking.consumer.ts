import { consume, createOutbox, type Broker, type Consumer, type DbPool } from '@barpraza/service-kit';
import type { WaitlistService } from '../application/waitlist.service.js';
import { deleteCustomerEntries } from '../infrastructure/waitlist.repository.js';

export const BOOKING_QUEUE = 'booking.events';
export const BOOKING_BINDINGS = ['venue.status', 'customer.erasure_requested'];

/** Notifies the waitlist when the venue takes orders again and forgets a customer who asks for it. */
export function consumeBookingEvents(deps: {
  broker: Broker;
  pool: DbPool;
  waitlist: Pick<WaitlistService, 'notifyIfOpen'>;
  onError: (error: unknown) => void;
}): Promise<Consumer> {
  return consume({
    broker: deps.broker,
    pool: deps.pool,
    queue: BOOKING_QUEUE,
    bindings: BOOKING_BINDINGS,
    handler: async (event, tx) => {
      if (event.type === 'venue.status') return deps.waitlist.notifyIfOpen();
      const { customer_id, request_id } = event.data as { customer_id: string | null; request_id: string };
      if (customer_id !== null) await deleteCustomerEntries(tx, customer_id);
      await createOutbox({ producer: 'booking', venueId: event.venue_id }).enqueue(tx, 'erasure.done', {
        request_id,
        service: 'booking',
      });
    },
    onError: deps.onError,
  });
}
