import { z } from 'zod';

const TIMEOUT_MS = 2000;

const eventSchema = z.object({
  starts_at: z.iso.datetime({ offset: true }).transform((value) => new Date(value)),
  capacity: z.number().nullable(),
  rsvp_enabled: z.boolean(),
});

export type BarEvent = z.infer<typeof eventSchema>;
export type ReadEvent = (id: string) => Promise<BarEvent | null>;

/** bp-content could not be asked. */
export class ContentUnavailable extends Error {}

/** Reads a published event of bp-content; null when there is none. */
export function createContentClient(contentUrl: string): ReadEvent {
  return async (id) => {
    try {
      const response = await fetch(`${contentUrl}/api/v1/events/${encodeURIComponent(id)}`, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`event request failed: ${String(response.status)}`);
      return eventSchema.parse(await response.json());
    } catch (error) {
      throw new ContentUnavailable('The event cannot be asked now', { cause: error });
    }
  };
}
