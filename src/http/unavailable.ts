import type { ErrorRequestHandler } from 'express';
import { ContentUnavailable } from '../infrastructure/content-client.js';
import { VenueUnavailable } from '../infrastructure/venue-client.js';
import { refuse } from './body.js';

const RETRY_SECONDS = '5';

/** Answers 503 when another service cannot be asked now. */
export const unavailableErrors: ErrorRequestHandler = (error, _req, res, next) => {
  if (error instanceof VenueUnavailable) {
    res.setHeader('Retry-After', RETRY_SECONDS);
    refuse(res, 503, 'venue_unavailable', 'The venue cannot be checked now');
  } else if (error instanceof ContentUnavailable) {
    res.setHeader('Retry-After', RETRY_SECONDS);
    refuse(res, 503, 'content_unavailable', 'The event cannot be checked now');
  } else {
    next(error);
  }
};
