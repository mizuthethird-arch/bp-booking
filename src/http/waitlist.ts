import type { createAuth, CustomerIdentity } from '@barpraza/service-kit';
import type { Express, RequestHandler } from 'express';
import { z } from 'zod';
import type { WaitlistService } from '../application/waitlist.service.js';
import { parseContact } from '../domain/contact.js';
import { noStore, refuse, requireBody } from './body.js';
import { requireCsrf, type CsrfOptions } from './csrf.js';
import { requireVenue } from './own-venue.js';

export interface WaitlistRouteDeps {
  waitlist: WaitlistService;
  auth: Pick<ReturnType<typeof createAuth>, 'requireStaff' | 'requireCustomer'>;
  csrf: CsrfOptions;
  writeLimit: RequestHandler;
  venueId: string;
}

const waitlistInput = z.strictObject({
  contact: z
    .string()
    .max(254)
    .transform(parseContact)
    .refine((contact) => contact !== null)
    .optional()
    .transform((contact) => contact ?? null),
  locale: z.enum(['es', 'gl']).default('es'),
  consent: z.literal(true),
});

/** Registers the waitlist: public to join, and the list and the notice for the staff (reservations.manage). */
export function registerWaitlistRoutes(
  app: Express,
  { waitlist, auth, csrf, writeLimit, venueId }: WaitlistRouteDeps,
): void {
  const staff = [noStore, auth.requireStaff('reservations.manage'), requireVenue(venueId)];
  const requireCustomer = auth.requireCustomer();

  /** A guest and an expired session are the same here. */
  const readCustomer: RequestHandler = async (req, res, next) => {
    try {
      await requireCustomer(req, res, () => undefined);
    } catch {
      delete res.locals['customer'];
    }
    next();
  };

  app.post(
    '/api/v1/waitlist',
    noStore,
    writeLimit,
    readCustomer,
    requireBody(waitlistInput, 'Send a phone or an email and the consent'),
    async (_req, res) => {
      const input = res.locals['input'] as z.infer<typeof waitlistInput>;
      const customerId = (res.locals['customer'] as CustomerIdentity | undefined)?.userId ?? null;
      if (customerId === null && input.contact === null) {
        refuse(res, 422, 'validation_error', 'Send a phone or an email');
        return;
      }
      const result = await waitlist.join({ customerId, contact: input.contact, locale: input.locale });
      if (result === 'orders_open') refuse(res, 409, result, 'The bar is taking orders now');
      else res.status(201).json(result);
    },
  );

  app.get('/api/v1/waitlist', ...staff, async (_req, res) => {
    res.json(await waitlist.list());
  });

  app.post('/api/v1/waitlist/notify', ...staff, requireCsrf(csrf), async (_req, res) => {
    res.json(await waitlist.notifyAll());
  });
}
