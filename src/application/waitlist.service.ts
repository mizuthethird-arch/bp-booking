import { randomUUID } from 'node:crypto';
import { withTransaction, type DbPool } from '@barpraza/service-kit';
import { maskContact, type Contact } from '../domain/contact.js';
import { lockName } from '../infrastructure/locks.js';
import type { SendMessage, SendResult } from '../infrastructure/notify-client.js';
import type { VenueClient } from '../infrastructure/venue-client.js';
import {
  claimWaiting,
  countWaiting,
  findWaiting,
  insertEntry,
  listEntries,
  markNotified,
  type WaitlistRow,
} from '../infrastructure/waitlist.repository.js';

const RETRY_MS = 2 * 60_000;

export interface WaitlistDeps {
  pool: DbPool;
  venueId: string;
  takesOrders: VenueClient['takesOrders'];
  send: SendMessage;
  publicSiteUrl: string;
  now?: () => Date;
}

export interface Waiting {
  customerId: string | null;
  contact: Contact | null;
  locale: WaitlistRow['locale'];
}

/** People who want one notice when the bar takes orders again. */
export function createWaitlistService(deps: WaitlistDeps) {
  const { pool, venueId, takesOrders } = deps;
  const now = deps.now ?? ((): Date => new Date());

  /** A signed-in customer gets a push; without a device, the contact they left. */
  async function notifyOne(entry: WaitlistRow): Promise<SendResult> {
    const message = {
      template: 'waitlist_reopened',
      locale: entry.locale,
      variables: { url: `${deps.publicSiteUrl}/carta` },
    } as const;
    if (entry.customer_id !== null) {
      const result = await deps.send({ ...message, channel: 'push', to: entry.customer_id });
      if (result !== 'no_device' || entry.contact === null) return result;
    }
    const to = String(entry.contact);
    return deps.send({ ...message, channel: to.includes('@') ? 'email' : 'sms', to });
  }

  async function notifyAll(): Promise<{ notified: number; failed: number }> {
    const retryAt = new Date(now().getTime() + RETRY_MS);
    const entries = await withTransaction(pool, (tx) => claimWaiting(tx, venueId, now(), retryAt));
    let notified = 0;
    for (const entry of entries) {
      if ((await notifyOne(entry)) !== 'sent') continue;
      await markNotified(pool, entry.id, now());
      notified += 1;
    }
    return { notified, failed: entries.length - notified };
  }

  return {
    async join({ customerId, contact, locale }: Waiting) {
      if (await takesOrders()) return 'orders_open';
      return withTransaction(pool, async (tx) => {
        await lockName(tx, `waitlist:${venueId}`);
        const entry: WaitlistRow = {
          id: randomUUID(),
          venue_id: venueId,
          customer_id: customerId,
          contact: contact?.value ?? null,
          channel: customerId === null && contact !== null ? contact.channel : 'push',
          locale,
          notified_at: null,
          created_at: now(),
        };
        const waiting = await findWaiting(tx, entry);
        if (waiting === null) await insertEntry(tx, entry);
        const { id, channel } = waiting ?? entry;
        return { id, channel };
      });
    },

    async list() {
      const entries = await listEntries(pool, venueId);
      return {
        waiting: entries.filter(({ notified_at }) => notified_at === null).length,
        items: entries.map(({ id, contact, channel, created_at, notified_at }) => ({
          id,
          contact: contact === null ? '' : maskContact(contact),
          channel,
          created_at: created_at.toISOString(),
          notified_at: notified_at?.toISOString() ?? null,
        })),
      };
    },

    notifyAll,

    async notifyIfOpen(): Promise<void> {
      if ((await countWaiting(pool, venueId)) > 0 && (await takesOrders())) await notifyAll();
    },
  };
}

export type WaitlistService = ReturnType<typeof createWaitlistService>;
