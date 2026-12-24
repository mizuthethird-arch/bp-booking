import { AppError, type createAuth, type StaffIdentity } from '@barpraza/service-kit';
import type { Express, RequestHandler, Response } from 'express';
import type { TableQrService } from '../application/table-qr.service.js';
import { noStore, refuse } from './body.js';
import { requireCsrf, type CsrfOptions } from './csrf.js';

const TOKEN = /^[0-9a-f]{32}$/;

export interface TableQrRouteDeps {
  qr: TableQrService;
  auth: Pick<ReturnType<typeof createAuth>, 'requireStaff' | 'requireService'>;
  csrf: CsrfOptions;
  /** Limits the public reads per client address, so tokens cannot be guessed. */
  readLimit: RequestHandler;
  venueId: string;
}

const refuseCookies: RequestHandler = (req, _res, next) => {
  if (req.headers.cookie !== undefined) throw new AppError('forbidden', 'Forbidden');
  next();
};

const notFound = (res: Response, message: string): void => refuse(res, 404, 'not_found', message);

/** Registers the QR of the tables: create or rotate (staff), read (public) and resolve (services). */
export function registerTableQrRoutes(app: Express, deps: TableQrRouteDeps): void {
  const { qr, auth, venueId } = deps;

  const readTable: RequestHandler<{ token: string }> = async (req, res) => {
    const { token } = req.params;
    const table = TOKEN.test(token) ? await qr.resolve(token) : 'not_found';
    if (table === 'not_found') notFound(res, 'No table has this QR');
    else if (table === 'rotated') refuse(res, 410, 'qr_rotated', 'This QR was replaced by a new one');
    else res.json(table);
  };

  app.post(
    '/api/v1/tables/:id/qr',
    noStore,
    auth.requireStaff('settings.manage'),
    requireCsrf(deps.csrf),
    async (req, res) => {
      const staff = res.locals['staff'] as StaffIdentity;
      const code = staff.venueId === venueId ? await qr.rotate(String(req.params['id'])) : 'not_found';
      if (code === 'not_found') notFound(res, 'Table not found');
      else res.status(201).json(code);
    },
  );
  app.get('/api/v1/qr/:token', noStore, deps.readLimit, readTable);
  app.get('/internal/qr/:token', noStore, refuseCookies, auth.requireService('qr.resolve'), readTable);
}
