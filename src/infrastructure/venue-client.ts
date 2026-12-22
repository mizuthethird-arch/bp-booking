import { z } from 'zod';

const TIMEOUT_MS = 2000;

const tableSchema = z.object({
  id: z.string(),
  label: z.string(),
  zone_name: z.string(),
  is_active: z.boolean(),
});

export type VenueTable = z.infer<typeof tableSchema>;

/** bp-venue could not say whether a table exists. */
export class VenueUnavailable extends Error {}

export interface VenueClientOptions {
  venueUrl: string;
  getServiceToken: (scope: string) => Promise<string>;
}

/** Reads one table from bp-venue with a service token; null when the venue does not have it. */
export function createVenueClient(options: VenueClientOptions): (tableId: string) => Promise<VenueTable | null> {
  return async (tableId) => {
    try {
      const token = await options.getServiceToken('venue.tables');
      const response = await fetch(`${options.venueUrl}/internal/venue/tables/${encodeURIComponent(tableId)}`, {
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`venue table request failed: ${String(response.status)}`);
      return tableSchema.parse(await response.json());
    } catch (error) {
      throw new VenueUnavailable('The venue cannot be asked now', { cause: error });
    }
  };
}
