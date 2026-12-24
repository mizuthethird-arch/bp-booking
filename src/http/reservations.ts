import { idempotent, type createAuth, type DbPool } from '@barpraza/service-kit';
import type { Express, RequestHandler } from 'express';
import { z } from 'zod';
import type {
  ManualReservation,
  ReservationChange,
  ReservationsService,
  WebReservation,
} from '../application/reservations.service.js';
import { normalizePhone } from '../domain/contact.js';
import { noStore, refusal, refuse, requireBody } from './body.js';
import { requireCsrf, type CsrfOptions } from './csrf.js';
import { retryOnDeadlock } from './deadlock.js';
import { requireVenue } from './own-venue.js';

export interface ReservationRouteDeps {
  pool: DbPool;
  reservations: ReservationsService;
  auth: Pick<ReturnType<typeof createAuth>, 'requireStaff'>;
  csrf: CsrfOptions;
  readLimit: RequestHandler;
  /** Limits what the public can write per client address. */
  writeLimit: RequestHandler;
  venueId: string;
}

const MAX_WEB_PARTY = 8;
const MAX_PARTY = 60;

const instant = z.iso.datetime({ offset: true }).transform((value) => new Date(value));
const day = z.iso.date();
const phone = z
  .string()
  .transform(normalizePhone)
  .refine((value) => value !== null);
const note = z
  .string()
  .trim()
  .max(300)
  .nullish()
  .transform((value) => value || null);
const entry = z.strictObject({
  name: z.string().trim().min(1).max(80),
  starts_at: instant,
  zone: z.enum(['inside', 'terrace', 'any']).default('any'),
  note,
});
const webInput = entry
  .extend({
    phone,
    party_size: z.number().int().min(1).max(MAX_WEB_PARTY),
    locale: z.enum(['es', 'gl']).default('es'),
    privacy_accepted: z.literal(true),
  })
  .transform(({ name, phone, party_size, starts_at, zone, note, locale }) => ({
    name,
    phone,
    party_size,
    starts_at,
    zone,
    note,
    locale,
  }));
const tableLabel = z.string().trim().min(1).max(40);
const manualInput = entry.extend({
  phone: phone.optional().transform((value) => value ?? null),
  party_size: z.number().int().min(1).max(MAX_PARTY),
  table_label: tableLabel.optional().transform((value) => value ?? null),
  source: z.enum(['phone', 'whatsapp', 'walk_in']),
  notify: z.boolean().default(false),
});
const changeInput = z
  .strictObject({
    status: z.enum(['confirmed', 'seated', 'no_show', 'cancelled']).optional(),
    starts_at: instant.optional(),
    party_size: z.number().int().min(1).max(MAX_PARTY).optional(),
    table_label: tableLabel.nullable().optional(),
  })
  .refine((input) => Object.keys(input).length > 0);
const availabilityInput = z.object({ date: day, party_size: z.coerce.number().int().min(1).max(MAX_WEB_PARTY) });

const REFUSALS = {
  closed_hours: { status: 409, message: 'The bar is closed at that time' },
  full: { status: 409, message: 'There is no room at that time' },
  not_found: { status: 404, message: 'Reservation not found' },
  invalid_transition: { status: 409, message: 'The reservation cannot change like that' },
} as const;

/** Registers the reservations: the free times and the request of the web, and the day of the staff (reservations.manage). */
export function registerReservationRoutes(app: Express, deps: ReservationRouteDeps): void {
  const { reservations, pool } = deps;
  const staff = [noStore, deps.auth.requireStaff('reservations.manage'), requireVenue(deps.venueId)];
  const csrf = requireCsrf(deps.csrf);

  app.get('/api/v1/reservations/availability', noStore, deps.readLimit, async (req, res) => {
    const input = availabilityInput.safeParse(req.query);
    if (!input.success) refuse(res, 422, 'validation_error', 'Send a date and a party_size of 1 to 8');
    else res.json(await reservations.availability(input.data.date, input.data.party_size));
  });

  app.post(
    '/api/v1/reservations',
    noStore,
    deps.writeLimit,
    requireBody(webInput, 'Send name, phone, party_size (1 to 8), starts_at and privacy_accepted'),
    retryOnDeadlock((req, res, next) =>
      idempotent(pool, 'reservations', async (_req, tx) => {
        const result = await reservations.request(tx, res.locals['input'] as WebReservation);
        if (typeof result === 'string') return refusal(REFUSALS[result].status, result, REFUSALS[result].message);
        return { status: 201, body: result };
      })(req, res, next),
    ),
  );

  app.get('/api/v1/reservations', ...staff, async (req, res) => {
    const date = day.safeParse(req.query['date']);
    if (!date.success) refuse(res, 422, 'validation_error', 'Send a date');
    else res.json(await reservations.day(date.data));
  });

  app.get('/api/v1/reservations/week', ...staff, async (req, res) => {
    const date = day.safeParse(req.query['date']);
    if (!date.success) refuse(res, 422, 'validation_error', 'Send a date');
    else res.json(await reservations.week(date.data));
  });

  app.post(
    '/api/v1/reservations/manual',
    ...staff,
    csrf,
    requireBody(manualInput, 'Send name, party_size, starts_at and source'),
    retryOnDeadlock((req, res, next) =>
      idempotent(pool, 'reservations-manual', async (_req, tx) => {
        const result = await reservations.writeDown(tx, res.locals['input'] as ManualReservation);
        if (typeof result === 'string') return refusal(REFUSALS[result].status, result, REFUSALS[result].message);
        return { status: 201, body: result };
      })(req, res, next),
    ),
  );

  app.patch(
    '/api/v1/reservations/:id',
    ...staff,
    csrf,
    requireBody(changeInput, 'Send status, starts_at, party_size or table_label'),
    async (req, res) => {
      const result = await reservations.change(String(req.params['id']), res.locals['input'] as ReservationChange);
      if (typeof result === 'string') refuse(res, REFUSALS[result].status, result, REFUSALS[result].message);
      else res.json(result);
    },
  );
}
