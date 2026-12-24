import { randomUUID } from 'node:crypto';
import { byIp, createMemoryStore, rateLimit } from '@barpraza/service-kit';
import { expectMatchesOpenApi } from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import type { Response } from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SendMessage } from '../src/infrastructure/notify-client.js';
import { VenueUnavailable } from '../src/infrastructure/venue-client.js';
import { NOW, TONIGHT_AT_9 } from './fixtures.js';
import { testServices, VENUE_ID, type Fakes } from './helpers.js';
import { startBooking, type Booking } from './setup.js';

const TODAY = '2027-01-08';
const REQUEST = {
  name: 'Ana',
  phone: '600 123 456',
  party_size: 4,
  starts_at: TONIGHT_AT_9,
  zone: 'terrace',
  note: 'Con carrito',
  privacy_accepted: true,
};
const CALL = { name: 'Luis', party_size: 2, starts_at: TONIGHT_AT_9, source: 'phone' };

let booking: Booking;
beforeAll(async () => {
  booking = await startBooking();
});
afterAll(() => booking.stop());
beforeEach(() => booking.clean());

const ask = (body: object = {}, fakes?: Partial<Fakes>, key: string = randomUUID()) =>
  booking
    .guest(fakes)
    .post('/api/v1/reservations')
    .set('Idempotency-Key', key)
    .send({ ...REQUEST, ...body });
const writeDown = async (body: object = {}, fakes?: Partial<Fakes>) =>
  (await booking.staff(fakes))
    .post('/api/v1/reservations/manual')
    .set('Idempotency-Key', randomUUID())
    .send({ ...CALL, ...body });
const change = async (id: string, body: object, fakes?: Partial<Fakes>) =>
  (await booking.staff(fakes)).patch(`/api/v1/reservations/${id}`).send(body);
const day = async (date = TODAY, fakes?: Partial<Fakes>) =>
  (await booking.staff(fakes)).get('/api/v1/reservations').query({ date });
const venueDown = { readRules: () => Promise.reject(new VenueUnavailable()) };

function expectRefusal(res: Response, status: number, code: string): void {
  expect([res.status, res.body.error?.code]).toEqual([status, code]);
}

describe('GET /reservations/availability', () => {
  const read = (query: object, fakes?: Partial<Fakes>) =>
    booking.guest(fakes).get('/api/v1/reservations/availability').query(query);

  it('gives every half hour of the day and marks the full ones', async () => {
    await ask({ party_size: 8 });
    const res = await read({ date: TODAY, party_size: 4 });
    expectMatchesOpenApi(res, 'booking', 'getReservationsAvailability');
    const slots = res.body.slots as { time: string; available: boolean }[];
    expect(slots.map(({ time }) => time).slice(0, 3)).toEqual(['20:00', '20:30', '21:00']);
    expect(slots.at(-1)?.time).toBe('01:00');
    const free = slots.filter(({ available }) => available).map(({ time }) => time);
    expect(free).toEqual(['23:00', '23:30', '00:00', '00:30', '01:00']);
  });

  it('leaves out the times that have passed, the closed days and the days too far away', async () => {
    const later = await read({ date: TODAY, party_size: 2 }, { now: () => new Date('2027-01-08T22:45:00.000Z') });
    expect((later.body.slots as { time: string }[])[0]?.time).toBe('00:00');
    expect((await read({ date: '2027-01-09', party_size: 2 })).body.slots).toEqual([]);
    expect((await read({ date: '2027-06-01', party_size: 2 })).body.slots).toEqual([]);
  });

  it.each([{ date: 'hoy', party_size: 2 }, { date: TODAY, party_size: 9 }, { date: TODAY }])(
    'answers 422 to %j',
    async (query) => {
      const res = await read(query);
      expectRefusal(res, 422, 'validation_error');
      expectMatchesOpenApi(res, 'booking', 'getReservationsAvailability');
    },
  );

  it('answers 503 while the venue is down', async () => {
    const res = await read({ date: TODAY, party_size: 2 }, venueDown);
    expectRefusal(res, 503, 'venue_unavailable');
    expect(res.headers['retry-after']).toBe('5');
    expectMatchesOpenApi(res, 'booking', 'getReservationsAvailability');
  });
});

describe('POST /reservations', () => {
  it('stores a pending request and publishes reservation.created without personal data', async () => {
    const res = await ask();
    expect(res.status).toBe(201);
    expectMatchesOpenApi(res, 'booking', 'postReservations');
    expect(res.body).toEqual({ id: res.body.id, status: 'pending', party_size: 4, starts_at: TONIGHT_AT_9 });
    const [events] = await booking.pool.query<RowDataPacket[]>('SELECT type, payload FROM outbox');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'reservation.created',
      payload: { data: { reservation_id: res.body.id, party_size: 4, starts_at: TONIGHT_AT_9 } },
    });
    expect((await day()).body.items[0]).toMatchObject({
      phone: '+34600123456',
      zone: 'terrace',
      note: 'Con carrito',
      source: 'web',
    });
  });

  it('answers the same to the same Idempotency-Key and stores it once', async () => {
    const key = randomUUID();
    const answers = [await ask({}, {}, key), await ask({}, {}, key)];
    expect(answers[0]?.body).toEqual(answers[1]?.body);
    expect((await day()).body.count).toBe(1);
  });

  it.each([
    ['a closed time', '2027-01-08T17:00:00.000Z'],
    ['a closed day', '2027-01-09T20:00:00.000Z'],
    ['a time between two slots', '2027-01-08T20:10:00.000Z'],
    ['the past', '2027-01-07T20:00:00.000Z'],
    ['less than an hour before closing', '2027-01-09T00:30:00.000Z'],
    ['a day too far away', '2027-06-01T19:00:00.000Z'],
  ])('refuses %s with closed_hours', async (_name, starts_at) => {
    const res = await ask({ starts_at });
    expectRefusal(res, 409, 'closed_hours');
    expectMatchesOpenApi(res, 'booking', 'postReservations');
    expect((await day()).body.count).toBe(0);
  });

  it('refuses a group that does not fit, and takes it once another one is cancelled', async () => {
    const first = await ask({ party_size: 8 });
    expectRefusal(await ask({ party_size: 3 }), 409, 'full');
    expect((await ask({ party_size: 2 })).status).toBe(201);
    await change(first.body.id, { status: 'cancelled' });
    expect((await ask({ party_size: 8 })).status).toBe(201);
  });

  it('never goes over the capacity when many ask at the same time', async () => {
    const answers = await Promise.all(Array.from({ length: 6 }, () => ask({ party_size: 4 })));
    expect(answers.map(({ status }) => status).sort()).toEqual([201, 201, 409, 409, 409, 409]);
    expect((await day()).body.people).toBe(8);
  });

  it.each([
    { name: ' ' },
    { name: 'a'.repeat(81) },
    { phone: '12345' },
    { phone: 'ana@example.test' },
    { party_size: 0 },
    { party_size: 9 },
    { starts_at: 'mañana' },
    { zone: 'roof' },
    { note: 'a'.repeat(301) },
    { privacy_accepted: false },
    { status: 'confirmed' },
  ])('answers 422 to %j', async (body) => {
    const res = await ask(body);
    expectRefusal(res, 422, 'validation_error');
    expectMatchesOpenApi(res, 'booking', 'postReservations');
  });

  it('stops an address that asks too much', async () => {
    const rule = { name: 'booking-write-ip', limit: 1, windowMs: 60_000, key: byIp };
    const app = booking.guest({ writeLimit: rateLimit(createMemoryStore(), [rule]) });
    const send = () =>
      app
        .post('/api/v1/reservations')
        .set('X-Forwarded-For', '10.0.0.1')
        .set('Idempotency-Key', randomUUID())
        .send(REQUEST);
    expect((await send()).status).toBe(201);
    expectRefusal(await send(), 429, 'rate_limited');
  });

  it('answers 503 while the venue is down and stores nothing', async () => {
    expectRefusal(await ask({}, venueDown), 503, 'venue_unavailable');
    expect((await day()).body.count).toBe(0);
  });
});

describe('the reservations of the staff', () => {
  it('writes down a call as confirmed, also over the capacity and at any minute', async () => {
    const res = await writeDown({ party_size: 30, starts_at: '2027-01-08T20:10:00.000Z', table_label: 'T4' });
    expect(res.status).toBe(201);
    expectMatchesOpenApi(res, 'booking', 'postReservationsManual');
    expect(res.body).toMatchObject({
      status: 'confirmed',
      phone: null,
      table_label: 'T4',
      source: 'phone',
      zone: 'any',
    });
    const [events] = await booking.pool.query<RowDataPacket[]>('SELECT id FROM outbox');
    expect(events).toEqual([]);
  });

  it('writes nothing down outside the opening hours', async () => {
    const res = await writeDown({ starts_at: '2027-01-09T20:00:00.000Z' });
    expectRefusal(res, 409, 'closed_hours');
    expectMatchesOpenApi(res, 'booking', 'postReservationsManual');
  });

  it('answers 422 to a wrong entry, a wrong change and a wrong day', async () => {
    const entry = await writeDown({ source: 'web' });
    expectRefusal(entry, 422, 'validation_error');
    expectMatchesOpenApi(entry, 'booking', 'postReservationsManual');
    for (const body of [{}, { status: 'pending' }, { party_size: 0 }, { table_label: '' }]) {
      const res = await change(randomUUID(), body);
      expectRefusal(res, 422, 'validation_error');
      expectMatchesOpenApi(res, 'booking', 'patchReservationsById');
    }
    expectRefusal(await day('hoy'), 422, 'validation_error');
  });

  it('shows the business day by time with its totals', async () => {
    await writeDown({ starts_at: '2027-01-09T00:00:00.000Z', name: 'Tarde' });
    await ask();
    await writeDown({ starts_at: '2027-01-10T20:00:00.000Z' });
    const gone = await writeDown();
    await change(gone.body.id, { status: 'cancelled' });
    const res = await day();
    expectMatchesOpenApi(res, 'booking', 'getReservations');
    expect(res.body).toMatchObject({ date: TODAY, count: 2, pending: 1, people: 6, capacity: 10, no_show_pct: 0 });
    expect((res.body.items as { name: string }[]).map(({ name }) => name)).toEqual(['Ana', 'Luis', 'Tarde']);
  });

  it('counts the no-shows of the last 30 days', async () => {
    for (const status of ['no_show', 'seated', 'seated']) {
      const { body } = await writeDown();
      expect((await change(body.id, { status })).body.status).toBe(status);
    }
    expect((await day()).body.no_show_pct).toBe(33);
  });

  it('moves a reservation, its size and its table', async () => {
    const { body } = await writeDown({ table_label: 'T4' });
    const starts_at = '2027-01-08T21:30:00.000Z';
    const moved = await change(body.id, { starts_at, party_size: 5, table_label: null });
    expectMatchesOpenApi(moved, 'booking', 'patchReservationsById');
    expect(moved.body).toMatchObject({ starts_at, party_size: 5, table_label: null, status: 'confirmed' });
    expectRefusal(await change(body.id, { starts_at: '2027-01-08T12:00:00.000Z' }), 409, 'closed_hours');
    expectRefusal(await change(body.id, { starts_at }, venueDown), 503, 'venue_unavailable');
  });

  it('refuses a change that makes no sense, and an unknown reservation', async () => {
    const { body } = await ask();
    expectRefusal(await change(body.id, { status: 'seated' }), 409, 'invalid_transition');
    await change(body.id, { status: 'cancelled' });
    for (const again of [{ status: 'confirmed' }, { status: 'cancelled' }, { party_size: 2 }]) {
      const res = await change(body.id, again);
      expectRefusal(res, 409, 'invalid_transition');
      expectMatchesOpenApi(res, 'booking', 'patchReservationsById');
    }
    expectRefusal(await change(randomUUID(), { status: 'confirmed' }), 404, 'not_found');
  });

  it('needs a session with reservations.manage of this venue, and the CSRF header', async () => {
    const path = `/api/v1/reservations?date=${TODAY}`;
    const guest = booking.guest();
    expect((await guest.get(path)).status).toBe(401);
    expect((await guest.get(path).set('Cookie', await booking.cookie(['orders.view']))).status).toBe(403);
    const elsewhere = await booking.cookie(['reservations.manage'], { venue_id: randomUUID() });
    expect((await guest.get(path).set('Cookie', elsewhere)).status).toBe(403);
    const mine = await booking.cookie(['reservations.manage']);
    expectRefusal(
      await guest.patch(`/api/v1/reservations/${randomUUID()}`).set('Cookie', mine).send({ party_size: 2 }),
      403,
      'csrf',
    );
    expectRefusal(await guest.post('/api/v1/reservations/manual').set('Cookie', mine).send(CALL), 403, 'csrf');
  });
});

describe('GET /reservations/week', () => {
  interface WeekDay {
    date: string;
    count: number;
    pending: number;
    people: number;
    items: { name: string }[];
  }
  const PATH = '/api/v1/reservations/week';
  const week = async (query: object = { date: TODAY }) => (await booking.staff()).get(PATH).query(query);
  const store = async (name: string, starts_at: string, changes: object = {}) => {
    const row = {
      id: randomUUID(),
      venue_id: VENUE_ID,
      status: 'confirmed',
      name,
      party_size: 2,
      starts_at: new Date(starts_at),
      zone: 'any',
      source: 'phone',
      locale: 'es',
      sends_sms: false,
      created_at: NOW,
      ...changes,
    };
    await booking.pool.query('INSERT INTO reservations SET ?', [row]);
    return row.id;
  };
  const namesByDay = (res: Response) =>
    Object.fromEntries(
      (res.body.days as WeekDay[])
        .filter(({ items }) => items.length > 0)
        .map(({ date, items }) => [date, items.map(({ name }) => name)]),
    );

  it('gives seven days from Monday to Sunday, also without reservations', async () => {
    const res = await week();
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expectMatchesOpenApi(res, 'booking', 'getReservationsWeek');
    const dates = ['04', '05', '06', '07', '08', '09', '10'].map((day) => `2027-01-${day}`);
    expect(res.body).toEqual({
      from: '2027-01-04',
      to: '2027-01-10',
      capacity: 10,
      days: dates.map((date) => ({ date, count: 0, pending: 0, people: 0, items: [] })),
    });
  });

  it('gives the same week for any of its days', async () => {
    await store('Ana', TONIGHT_AT_9);
    const friday = await week();
    for (const date of ['2027-01-04', '2027-01-10']) expect((await week({ date })).body).toEqual(friday.body);
    expect(namesByDay(await week({ date: '2027-01-11' }))).toEqual({});
  });

  it('counts who is coming and lists every status by time', async () => {
    await store('Tarde', '2027-01-09T00:00:00.000Z', { status: 'seated', party_size: 3 });
    await store('Ausente', '2027-01-08T21:00:00.000Z', { status: 'no_show' });
    await store('Pendiente', '2027-01-08T19:00:00.000Z', { status: 'pending', party_size: 4 });
    await store('Cancelada', '2027-01-08T19:30:00.000Z', { status: 'cancelled' });
    await store('Confirmada', TONIGHT_AT_9);
    const res = await week();
    expectMatchesOpenApi(res, 'booking', 'getReservationsWeek');
    const friday = (res.body.days as WeekDay[])[4];
    expect(friday).toMatchObject({ date: TODAY, count: 3, pending: 1, people: 9 });
    expect(namesByDay(res)).toEqual({ [TODAY]: ['Pendiente', 'Cancelada', 'Confirmada', 'Ausente', 'Tarde'] });
  });

  it('never gives the phone or the note', async () => {
    const id = await store('Ana', TONIGHT_AT_9, { phone: '+34600123456', note: 'Con carrito', table_label: 'T4' });
    const res = await week();
    expect((res.body.days as WeekDay[])[4]?.items).toEqual([
      { id, status: 'confirmed', name: 'Ana', party_size: 2, starts_at: TONIGHT_AT_9 },
    ]);
  });

  it.each([
    {
      name: 'a normal week',
      date: '2027-01-08',
      before: '2027-01-04T03:59:00.000Z',
      monday: { date: '2027-01-04', at: '2027-01-04T04:00:00.000Z' },
      saturday: { date: '2027-01-09', at: '2027-01-10T03:59:00.000Z' },
      sunday: { date: '2027-01-10', at: '2027-01-10T04:00:00.000Z' },
      night: '2027-01-11T01:00:00.000Z',
      after: '2027-01-11T04:00:00.000Z',
    },
    {
      name: 'the week over the end of the year',
      date: '2027-01-01',
      before: '2026-12-28T03:59:00.000Z',
      monday: { date: '2026-12-28', at: '2026-12-28T04:00:00.000Z' },
      saturday: { date: '2027-01-02', at: '2027-01-03T03:59:00.000Z' },
      sunday: { date: '2027-01-03', at: '2027-01-03T04:00:00.000Z' },
      night: '2027-01-04T01:00:00.000Z',
      after: '2027-01-04T04:00:00.000Z',
    },
    {
      name: 'the week of the clock change in March',
      date: '2027-03-28',
      before: '2027-03-22T03:59:00.000Z',
      monday: { date: '2027-03-22', at: '2027-03-22T04:00:00.000Z' },
      saturday: { date: '2027-03-27', at: '2027-03-28T02:59:00.000Z' },
      sunday: { date: '2027-03-28', at: '2027-03-28T03:00:00.000Z' },
      night: '2027-03-29T00:00:00.000Z',
      after: '2027-03-29T03:00:00.000Z',
    },
    {
      name: 'the week of the clock change in October',
      date: '2027-10-31',
      before: '2027-10-25T02:59:00.000Z',
      monday: { date: '2027-10-25', at: '2027-10-25T03:00:00.000Z' },
      saturday: { date: '2027-10-30', at: '2027-10-31T03:59:00.000Z' },
      sunday: { date: '2027-10-31', at: '2027-10-31T04:00:00.000Z' },
      night: '2027-11-01T01:00:00.000Z',
      after: '2027-11-01T04:00:00.000Z',
    },
  ])('starts every day at 05:00 in $name', async ({ date, before, monday, saturday, sunday, night, after }) => {
    await store('Antes', before);
    await store('Lunes', monday.at);
    await store('Sábado', saturday.at);
    await store('Domingo', sunday.at);
    await store('Lunes a las 02:00', night);
    await store('Después', after);
    const res = await week({ date });
    expectMatchesOpenApi(res, 'booking', 'getReservationsWeek');
    expect(res.body).toMatchObject({ from: monday.date, to: sunday.date });
    expect(res.body.days).toHaveLength(7);
    expect(namesByDay(res)).toEqual({
      [monday.date]: ['Lunes'],
      [saturday.date]: ['Sábado'],
      [sunday.date]: ['Domingo', 'Lunes a las 02:00'],
    });
  });

  it.each([{}, { date: '' }, { date: 'hoy' }, { date: '2027-02-30' }])('answers 422 to %j', async (query) => {
    const res = await week(query);
    expectRefusal(res, 422, 'validation_error');
    expectMatchesOpenApi(res, 'booking', 'getReservationsWeek');
  });

  it('needs a session with reservations.manage of this venue, and shows only its reservations', async () => {
    await store('Ajena', TONIGHT_AT_9, { venue_id: randomUUID() });
    expect(namesByDay(await week())).toEqual({});
    const read = (cookie = '') => booking.guest().get(PATH).query({ date: TODAY }).set('Cookie', cookie);
    const nobody = await read();
    expect(nobody.status).toBe(401);
    expectMatchesOpenApi(nobody, 'booking', 'getReservationsWeek');
    const elsewhere = await booking.cookie(['reservations.manage'], { venue_id: randomUUID() });
    for (const cookie of [await booking.cookie(['orders.view']), elsewhere]) {
      const res = await read(cookie);
      expect(res.status).toBe(403);
      expectMatchesOpenApi(res, 'booking', 'getReservationsWeek');
    }
  });
});

describe('the SMS of a reservation', () => {
  const send = vi.fn<SendMessage>();
  let time = NOW;
  const service = () => testServices(booking.pool, { send, now: () => time }).reservations;
  const minutes = (count: number) => new Date(NOW.getTime() + count * 60_000);

  beforeEach(() => {
    time = NOW;
    send.mockReset().mockResolvedValue('sent');
  });

  it('goes out once when the bar confirms, moves or cancels a request of the web', async () => {
    const { body } = await ask({ locale: 'gl' });
    await service().sendDue();
    expect(send).not.toHaveBeenCalled();
    await change(body.id, { status: 'confirmed' });
    await service().sendDue();
    await service().sendDue();
    expect(send).toHaveBeenCalledOnce();
    expect(send).toHaveBeenLastCalledWith({
      template: 'reservation_confirmed',
      channel: 'sms',
      to: '+34600123456',
      locale: 'gl',
      variables: { name: 'Ana', date: '08/01/2027', time: '21:00', party_size: '4' },
    });
    await change(body.id, { table_label: 'T4' });
    await service().sendDue();
    expect(send).toHaveBeenCalledOnce();
    await change(body.id, { starts_at: '2027-01-08T21:00:00.000Z' });
    await service().sendDue();
    expect(send.mock.lastCall?.[0].variables['time']).toBe('22:00');
    await change(body.id, { status: 'cancelled' });
    await service().sendDue();
    expect(send.mock.lastCall?.[0].template).toBe('reservation_cancelled');
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('goes out for a manual entry only when the staff asks and there is a phone', async () => {
    await writeDown({ phone: '600123456' });
    await writeDown({ notify: true });
    await service().sendDue();
    expect(send).not.toHaveBeenCalled();
    await writeDown({ phone: '600123456', notify: true });
    await service().sendDue();
    expect(send).toHaveBeenCalledOnce();
  });

  it('is tried again two minutes later, up to five times', async () => {
    send.mockResolvedValue('failed');
    await writeDown({ phone: '600123456', notify: true });
    await service().sendDue();
    time = minutes(1);
    await service().sendDue();
    expect(send).toHaveBeenCalledOnce();
    for (let attempt = 1; attempt < 8; attempt += 1) {
      time = minutes(attempt * 3);
      await service().sendDue();
    }
    expect(send).toHaveBeenCalledTimes(5);
  });

  it('is not lost when the reservation changes while the first one is on its way', async () => {
    const { body } = await writeDown({ phone: '600123456', notify: true });
    send.mockImplementationOnce(async () => {
      await change(body.id, { status: 'cancelled' });
      return 'sent';
    });
    await service().sendDue();
    await service().sendDue();
    expect(send.mock.calls.map(([message]) => message.template)).toEqual([
      'reservation_confirmed',
      'reservation_cancelled',
    ]);
  });
});
