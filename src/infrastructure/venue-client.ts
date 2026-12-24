import { z } from 'zod';
import type { OpeningRules } from '../domain/opening.js';

const TIMEOUT_MS = 2000;

const tableSchema = z.object({
  id: z.string(),
  label: z.string(),
  zone_name: z.string(),
  is_active: z.boolean(),
});
const shiftsSchema = z.array(z.object({ opens_at: z.string(), closes_at: z.string() }));
const rulesSchema = z.object({
  week: z.array(z.object({ weekday: z.number(), shifts: shiftsSchema })),
  closures: z.array(z.object({ date: z.string(), shifts: shiftsSchema })),
});
const statusSchema = z.object({ accepting_orders: z.boolean(), open_now: z.boolean() });

export type VenueTable = z.infer<typeof tableSchema>;

/** bp-venue could not be asked. */
export class VenueUnavailable extends Error {}

export interface VenueClientOptions {
  venueUrl: string;
  getServiceToken: (scope: string) => Promise<string>;
}

/** Reads the tables, the opening hours and the public status of bp-venue. */
export function createVenueClient({ venueUrl, getServiceToken }: VenueClientOptions) {
  async function read(path: string, scope?: string): Promise<unknown> {
    try {
      const headers = scope === undefined ? {} : { authorization: `Bearer ${await getServiceToken(scope)}` };
      const response = await fetch(`${venueUrl}${path}`, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`venue request failed: ${String(response.status)}`);
      return await response.json();
    } catch (error) {
      throw new VenueUnavailable('The venue cannot be asked now', { cause: error });
    }
  }

  function check<T>(schema: z.ZodType<T>, body: unknown): T {
    const result = schema.safeParse(body);
    if (!result.success) throw new VenueUnavailable('The venue answered something else', { cause: result.error });
    return result.data;
  }

  return {
    /** One table; null when the venue does not have it. */
    async readTable(tableId: string): Promise<VenueTable | null> {
      const body = await read(`/internal/venue/tables/${encodeURIComponent(tableId)}`, 'venue.tables');
      return body === null ? null : check(tableSchema, body);
    },

    readRules: async (): Promise<OpeningRules> =>
      check(rulesSchema, await read('/internal/venue/rules', 'venue.rules')),

    /** Whether a customer can order right now. */
    async takesOrders(): Promise<boolean> {
      const status = check(statusSchema, await read('/api/v1/venue/public-status'));
      return status.accepting_orders && status.open_now;
    },
  };
}

export type VenueClient = ReturnType<typeof createVenueClient>;
