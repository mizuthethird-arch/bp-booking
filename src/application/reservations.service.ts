import { randomUUID } from 'node:crypto';
import { createOutbox, withTransaction, type DbPool } from '@barpraza/service-kit';
import type { PoolConnection } from 'mysql2/promise';
import { fits, STAY_MS } from '../domain/capacity.js';
import { businessDate, businessDay, madridClock, weekOf } from '../domain/clock.js';
import { isOpenAt, slotsOf } from '../domain/opening.js';
import { lockName } from '../infrastructure/locks.js';
import type { SendMessage } from '../infrastructure/notify-client.js';
import {
  claimNotices,
  closeNotice,
  countArrivals,
  insertReservation,
  listReservations,
  listSeatings,
  lockReservation,
  updateReservation,
  type ReservationRow,
  type ReservationStatus,
} from '../infrastructure/reservations.repository.js';
import type { VenueClient } from '../infrastructure/venue-client.js';
import { countWaiting } from '../infrastructure/waitlist.repository.js';

const DAY_MS = 24 * 60 * 60_000;
const MAX_DAYS_AHEAD = 90;
const NO_SHOW_DAYS = 30;
const RETRY_MS = 2 * 60_000;
const MAX_NOTICE_ATTEMPTS = 5;

const NEXT: Record<ReservationStatus, ReservationStatus[]> = {
  pending: ['confirmed', 'cancelled'],
  confirmed: ['seated', 'no_show', 'cancelled'],
  seated: [],
  no_show: [],
  cancelled: [],
};

type Entry = Pick<ReservationRow, 'name' | 'party_size' | 'starts_at' | 'zone' | 'note'>;
export type WebReservation = Entry & Pick<ReservationRow, 'locale'> & { phone: string };
export type ManualReservation = Entry & Pick<ReservationRow, 'phone' | 'table_label' | 'source'> & { notify: boolean };
export type ReservationChange = Partial<Pick<ReservationRow, 'status' | 'starts_at' | 'party_size' | 'table_label'>>;

export interface ReservationsDeps {
  pool: DbPool;
  venueId: string;
  readRules: VenueClient['readRules'];
  send: SendMessage;
  capacity: number;
  now?: () => Date;
}

const toBody = (row: ReservationRow) => ({
  id: row.id,
  status: row.status,
  name: row.name,
  phone: row.phone,
  party_size: row.party_size,
  starts_at: row.starts_at.toISOString(),
  zone: row.zone,
  table_label: row.table_label,
  note: row.note,
  source: row.source,
  created_at: row.created_at.toISOString(),
});

const totalsOf = (rows: ReservationRow[]) => {
  const coming = rows.filter(({ status }) => status !== 'cancelled' && status !== 'no_show');
  return {
    count: coming.length,
    pending: coming.filter(({ status }) => status === 'pending').length,
    people: coming.reduce((sum, { party_size }) => sum + party_size, 0),
  };
};

export function createReservationsService(deps: ReservationsDeps) {
  const { pool, venueId, readRules, capacity } = deps;
  const now = deps.now ?? ((): Date => new Date());
  const outbox = createOutbox({ producer: 'booking', venueId });
  const isBookable = (at: Date): boolean => at > now() && at.getTime() < now().getTime() + MAX_DAYS_AHEAD * DAY_MS;
  const seatingsAround = (db: DbPool | PoolConnection, from: Date, to: Date) =>
    listSeatings(db, venueId, new Date(from.getTime() - STAY_MS), new Date(to.getTime() + STAY_MS));

  const newRow = (entry: Entry): Omit<ReservationRow, 'phone' | 'table_label' | 'source' | 'locale' | 'sends_sms'> => ({
    ...entry,
    id: randomUUID(),
    venue_id: venueId,
    status: 'pending',
    notice: null,
    notice_attempts: 0,
    created_at: now(),
  });

  return {
    async availability(date: string, partySize: number) {
      const slots = slotsOf(await readRules(), date).filter(isBookable);
      const { from, to } = businessDay(date);
      const seatings = await seatingsAround(pool, from, to);
      return {
        date,
        slots: slots.map((starts_at) => ({
          time: madridClock(starts_at).time,
          starts_at: starts_at.toISOString(),
          available: fits(seatings, { starts_at, party_size: partySize }, capacity),
        })),
      };
    },

    /** A customer asks for a table. It takes its place while the bar decides. */
    async request(tx: PoolConnection, input: WebReservation) {
      const { starts_at } = input;
      const slots = slotsOf(await readRules(), businessDate(starts_at)).filter(isBookable);
      if (!slots.some((slot) => slot.getTime() === starts_at.getTime())) return 'closed_hours';
      await lockName(tx, `room:${venueId}`);
      if (!fits(await seatingsAround(tx, starts_at, starts_at), input, capacity)) return 'full';
      const row: ReservationRow = { ...newRow(input), ...input, table_label: null, source: 'web', sends_sms: true };
      await insertReservation(tx, row);
      await outbox.enqueue(tx, 'reservation.created', {
        reservation_id: row.id,
        party_size: row.party_size,
        starts_at: starts_at.toISOString(),
      });
      return { id: row.id, status: row.status, party_size: row.party_size, starts_at: starts_at.toISOString() };
    },

    /** The staff writes down a call or a walk-in, already confirmed. */
    async writeDown(tx: PoolConnection, { notify, ...input }: ManualReservation) {
      if (!isOpenAt(await readRules(), input.starts_at)) return 'closed_hours';
      const sends_sms = notify && input.phone !== null;
      const row: ReservationRow = {
        ...newRow(input),
        ...input,
        status: 'confirmed',
        locale: 'es',
        sends_sms,
        notice: sends_sms ? 'confirmed' : null,
      };
      await insertReservation(tx, row);
      return toBody(row);
    },

    async day(date: string) {
      const { from, to } = businessDay(date);
      const rows = await listReservations(pool, venueId, from, to);
      const { seated, no_show } = await countArrivals(pool, venueId, new Date(now().getTime() - NO_SHOW_DAYS * DAY_MS));
      return {
        date,
        ...totalsOf(rows),
        capacity,
        no_show_pct: no_show === 0 ? 0 : Math.round((no_show * 100) / (seated + no_show)),
        waiting: await countWaiting(pool, venueId),
        items: rows.map(toBody),
      };
    },

    /** The business days of a week, without the phones and the notes. */
    async week(date: string) {
      const dates = weekOf(date);
      const readDay = async (day: string) => {
        const { from, to } = businessDay(day);
        const rows = await listReservations(pool, venueId, from, to);
        return {
          date: day,
          ...totalsOf(rows),
          items: rows.map(({ id, status, name, party_size, starts_at }) => ({
            id,
            status,
            name,
            party_size,
            starts_at: starts_at.toISOString(),
          })),
        };
      };
      return { from: dates[0], to: dates[6], capacity, days: await Promise.all(dates.map(readDay)) };
    },

    async change(id: string, change: ReservationChange) {
      if (change.starts_at !== undefined && !isOpenAt(await readRules(), change.starts_at)) return 'closed_hours';
      return withTransaction(pool, async (tx) => {
        const row = await lockReservation(tx, venueId, id);
        if (row === null) return 'not_found';
        const status = change.status ?? row.status;
        if (NEXT[row.status].length === 0) return 'invalid_transition';
        if (status !== row.status && !NEXT[row.status].includes(status)) return 'invalid_transition';
        const after: ReservationRow = { ...row, ...change };
        const isMoved = after.starts_at.getTime() !== row.starts_at.getTime();
        const isNews = status !== row.status || isMoved;
        if (row.sends_sms && isNews && (status === 'confirmed' || status === 'cancelled')) {
          Object.assign(after, { notice: status, notice_attempts: 0 });
        }
        await updateReservation(tx, after);
        return toBody(after);
      });
    },

    /** Sends the SMS that are due. One that fails is tried again later, up to five times. */
    async sendDue(): Promise<void> {
      const retryAt = new Date(now().getTime() + RETRY_MS);
      const due = await withTransaction(pool, (tx) => claimNotices(tx, now(), retryAt, MAX_NOTICE_ATTEMPTS));
      for (const row of due) {
        const { date, time } = madridClock(row.starts_at);
        const result = await deps.send({
          template: row.notice === 'cancelled' ? 'reservation_cancelled' : 'reservation_confirmed',
          channel: 'sms',
          to: String(row.phone),
          locale: row.locale,
          variables: {
            name: row.name,
            date: date.split('-').reverse().join('/'),
            time,
            party_size: String(row.party_size),
          },
        });
        if (result === 'sent') await closeNotice(pool, row.id, retryAt);
      }
    },
  };
}

export type ReservationsService = ReturnType<typeof createReservationsService>;
