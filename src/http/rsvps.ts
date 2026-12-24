import { idempotent, type createAuth, type DbPool } from '@barpraza/service-kit';
import type { Express, RequestHandler } from 'express';
import { z } from 'zod';
import type { RsvpsService } from '../application/rsvps.service.js';
import { madridClock } from '../domain/clock.js';
import { toCsv } from '../domain/csv.js';
import { noStore, refusal, refuse, requireBody } from './body.js';
import { retryOnDeadlock } from './deadlock.js';
import { requireVenue } from './own-venue.js';

export interface RsvpRouteDeps {
  pool: DbPool;
  rsvps: RsvpsService;
  auth: Pick<ReturnType<typeof createAuth>, 'requireStaff'>;
  readLimit: RequestHandler;
  writeLimit: RequestHandler;
  venueId: string;
}

const rsvpInput = z.strictObject({
  name: z.string().trim().min(1).max(80),
  party_size: z.number().int().min(1).max(8),
});

const listFormat = z.enum(['json', 'csv']).default('json');

const REFUSALS = {
  not_found: { status: 404, message: 'No open event has this id' },
  event_over: { status: 409, message: 'The event has already started' },
  event_full: { status: 409, message: 'The event is full' },
} as const;

/** Registers the sign-up to an event: public with a name, and the list of people for the staff (reservations.manage). */
export function registerRsvpRoutes(
  app: Express,
  { pool, rsvps, auth, readLimit, writeLimit, venueId }: RsvpRouteDeps,
): void {
  const staff = [noStore, auth.requireStaff('reservations.manage'), requireVenue(venueId)];

  app.get('/api/v1/events/:id/rsvp', noStore, readLimit, async (req, res) => {
    const result = await rsvps.count(String(req.params['id']));
    if (typeof result === 'string') refuse(res, REFUSALS[result].status, result, REFUSALS[result].message);
    else res.json(result);
  });

  app.post(
    '/api/v1/events/:id/rsvp',
    noStore,
    writeLimit,
    requireBody(rsvpInput, 'Send name and party_size (1 to 8)'),
    retryOnDeadlock((req, res, next) => {
      const eventId = String(req.params['id']);
      return idempotent(pool, `rsvp:${eventId}`.slice(0, 100), async (_req, tx) => {
        const result = await rsvps.signUp(tx, eventId, res.locals['input'] as z.infer<typeof rsvpInput>);
        if (typeof result === 'string') return refusal(REFUSALS[result].status, result, REFUSALS[result].message);
        return { status: 201, body: result };
      })(req, res, next);
    }),
  );

  app.delete('/api/v1/events/:id/rsvp/:rsvpId', noStore, writeLimit, async (req, res) => {
    await rsvps.takeBack(String(req.params['id']), String(req.params['rsvpId']));
    res.status(204).end();
  });

  app.get('/api/v1/events/:id/rsvps', ...staff, async (req, res) => {
    const format = listFormat.safeParse(req.query['format']);
    if (!format.success) {
      refuse(res, 422, 'validation_error', 'Send json or csv as the format');
      return;
    }
    const list = await rsvps.people(String(req.params['id']));
    if (format.data === 'json') {
      res.json(list);
      return;
    }
    const rows = list.items.map(({ name, party_size, created_at }) => {
      const { date, time } = madridClock(new Date(created_at));
      return [name, String(party_size), `${date} ${time}`];
    });
    res.setHeader('Content-Disposition', 'attachment; filename="asistentes.csv"');
    res.type('text/csv; charset=utf-8').send(toCsv([['Nombre', 'Personas', 'Respondió'], ...rows]));
  });
}
