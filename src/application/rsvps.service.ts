import { randomUUID } from 'node:crypto';
import type { DbPool } from '@barpraza/service-kit';
import type { PoolConnection } from 'mysql2/promise';
import type { BarEvent, ReadEvent } from '../infrastructure/content-client.js';
import { lockName } from '../infrastructure/locks.js';
import { countGoing, deleteRsvp, insertRsvp, listRsvps } from '../infrastructure/rsvps.repository.js';

export interface RsvpsDeps {
  pool: DbPool;
  venueId: string;
  readEvent: ReadEvent;
  now?: () => Date;
}

const placesLeft = ({ capacity }: BarEvent, going: number): number | null =>
  capacity === null ? null : Math.max(0, capacity - going);

/** Who comes to the events of the agenda. Nobody signs up over the capacity of an event. */
export function createRsvpsService({ pool, venueId, readEvent, now = () => new Date() }: RsvpsDeps) {
  async function openEvent(id: string): Promise<BarEvent | null> {
    const event = await readEvent(id);
    return event?.rsvp_enabled === true ? event : null;
  }

  return {
    async count(eventId: string) {
      const event = await openEvent(eventId);
      if (event === null) return 'not_found';
      const going = await countGoing(pool, eventId);
      return { going, places_left: placesLeft(event, going) };
    },

    async signUp(tx: PoolConnection, eventId: string, person: { name: string; party_size: number }) {
      const event = await openEvent(eventId);
      if (event === null) return 'not_found';
      if (event.starts_at <= now()) return 'event_over';
      await lockName(tx, `event:${eventId}`);
      const going = (await countGoing(tx, eventId)) + person.party_size;
      if (event.capacity !== null && going > event.capacity) return 'event_full';
      const id = randomUUID();
      await insertRsvp(tx, {
        id,
        venue_id: venueId,
        event_id: eventId,
        event_starts_at: event.starts_at,
        ...person,
        created_at: now(),
      });
      return { id, party_size: person.party_size, going, places_left: placesLeft(event, going) };
    },

    takeBack: (eventId: string, id: string): Promise<void> => deleteRsvp(pool, eventId, id),

    async people(eventId: string) {
      const rows = await listRsvps(pool, venueId, eventId);
      return {
        going: rows.reduce((sum, { party_size }) => sum + party_size, 0),
        items: rows.map(({ id, name, party_size, created_at }) => ({
          id,
          name,
          party_size,
          created_at: created_at.toISOString(),
        })),
      };
    },
  };
}

export type RsvpsService = ReturnType<typeof createRsvpsService>;
