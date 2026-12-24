import { AppError, type StaffIdentity } from '@barpraza/service-kit';
import type { RequestHandler } from 'express';

/** Refuses the staff of another venue. Goes after requireStaff(). */
export const requireVenue =
  (venueId: string): RequestHandler =>
  (_req, res, next) => {
    if ((res.locals['staff'] as StaffIdentity).venueId !== venueId) throw new AppError('forbidden', 'Forbidden');
    next();
  };
