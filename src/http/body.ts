import type { IdempotentResult } from '@barpraza/service-kit';
import type { RequestHandler, Response } from 'express';
import type { z } from 'zod';

const errorBody = (code: string, message: string) => ({ error: { code, message } });

/** Answers an error in the shared format, for the statuses service-kit has no code for. */
export function refuse(res: Response, status: number, code: string, message: string): void {
  res.status(status).json(errorBody(code, message));
}

/** The same error, as the stored answer of an idempotent request. */
export const refusal = (status: number, code: string, message: string): IdempotentResult => ({
  status,
  body: errorBody(code, message),
});

/** Checks the body and leaves the accepted value in `res.locals.input`; answers 422 otherwise. */
export function requireBody(schema: z.ZodType, message: string): RequestHandler {
  return (req, res, next) => {
    const input = schema.safeParse(req.body);
    if (!input.success) {
      refuse(res, 422, 'validation_error', message);
      return;
    }
    res.locals['input'] = input.data;
    next();
  };
}

export const noStore: RequestHandler = (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
};
