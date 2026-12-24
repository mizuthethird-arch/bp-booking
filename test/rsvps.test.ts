import { randomUUID } from 'node:crypto';
import { expectMatchesOpenApi } from '@barpraza/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ContentUnavailable, type BarEvent } from '../src/infrastructure/content-client.js';
import { NOW } from './fixtures.js';
import type { Fakes } from './helpers.js';
import { startBooking, type Booking } from './setup.js';

const EVENT = '66666666-6666-4666-8666-666666666666';
const event = (changes: Partial<BarEvent> = {}): Partial<Fakes> => ({
  readEvent: (id) =>
    Promise.resolve(
      id === EVENT
        ? { starts_at: new Date(NOW.getTime() + 60_000), capacity: 5, rsvp_enabled: true, ...changes }
        : null,
    ),
});

let booking: Booking;
beforeAll(async () => {
  booking = await startBooking();
});
afterAll(() => booking.stop());
beforeEach(() => booking.clean());

const signUp = (body: object = {}, fakes = event(), id = EVENT, key: string = randomUUID()) =>
  booking
    .guest(fakes)
    .post(`/api/v1/events/${id}/rsvp`)
    .set('Idempotency-Key', key)
    .send({ name: 'Ana', party_size: 2, ...body });
const count = (fakes = event(), id = EVENT) => booking.guest(fakes).get(`/api/v1/events/${id}/rsvp`);
const code = (res: { status: number; body: { error?: { code: string } } }) => [res.status, res.body.error?.code];

describe('the sign-up to an event', () => {
  it('counts the people and the places left', async () => {
    const res = await signUp();
    expect(res.status).toBe(201);
    expectMatchesOpenApi(res, 'booking', 'postEventsByIdRsvp');
    expect(res.body).toMatchObject({ party_size: 2, going: 2, places_left: 3 });
    const counted = await count();
    expectMatchesOpenApi(counted, 'booking', 'getEventsByIdRsvp');
    expect(counted.body).toEqual({ going: 2, places_left: 3 });
  });

  it('signs up once for the same Idempotency-Key', async () => {
    const key = randomUUID();
    await signUp({}, event(), EVENT, key);
    await signUp({}, event(), EVENT, key);
    expect((await count()).body.going).toBe(2);
  });

  it('never goes over the capacity, not even when many sign up together', async () => {
    const answers = await Promise.all(Array.from({ length: 4 }, () => signUp()));
    expect(answers.map(({ status }) => status).sort()).toEqual([201, 201, 409, 409]);
    const res = await signUp();
    expect(code(res)).toEqual([409, 'event_full']);
    expectMatchesOpenApi(res, 'booking', 'postEventsByIdRsvp');
    expect((await signUp({ party_size: 1 })).body.places_left).toBe(0);
  });

  it('has no end without a capacity', async () => {
    const res = await signUp({ party_size: 8 }, event({ capacity: null }));
    expect(res.body).toMatchObject({ going: 8, places_left: null });
    expectMatchesOpenApi(res, 'booking', 'postEventsByIdRsvp');
  });

  it('shows no places left when the bar lowers the capacity', async () => {
    await signUp({ party_size: 4 });
    expect((await count(event({ capacity: 2 }))).body).toEqual({ going: 4, places_left: 0 });
  });

  it('is closed for an unknown event, one without sign-up and one that started', async () => {
    expect(code(await signUp({}, event(), randomUUID()))).toEqual([404, 'not_found']);
    expect(code(await signUp({}, event({ rsvp_enabled: false })))).toEqual([404, 'not_found']);
    expect(code(await count(event({ rsvp_enabled: false })))).toEqual([404, 'not_found']);
    expect(code(await signUp({}, event({ starts_at: NOW })))).toEqual([409, 'event_over']);
  });

  it.each([{ name: '' }, { party_size: 0 }, { party_size: 9 }, { phone: '600123456' }])(
    'answers 422 to %j',
    async (body) => {
      expect(code(await signUp(body))).toEqual([422, 'validation_error']);
    },
  );

  it('answers 503 while the agenda is down', async () => {
    const down = { readEvent: () => Promise.reject(new ContentUnavailable()) };
    const res = await signUp({}, down);
    expect(code(res)).toEqual([503, 'content_unavailable']);
    expect(res.headers['retry-after']).toBe('5');
    expect(code(await count(down))).toEqual([503, 'content_unavailable']);
  });

  it('is taken back with its id, and only for its own event', async () => {
    const { body } = await signUp();
    const takeBack = (eventId: string) => booking.guest(event()).delete(`/api/v1/events/${eventId}/rsvp/${body.id}`);
    expect((await takeBack(randomUUID())).status).toBe(204);
    expect((await count()).body.going).toBe(2);
    expect((await takeBack(EVENT)).status).toBe(204);
    expect((await takeBack(EVENT)).status).toBe(204);
    expect((await count()).body.going).toBe(0);
  });

  it('shows the names only to the staff', async () => {
    await signUp();
    const path = `/api/v1/events/${EVENT}/rsvps`;
    expect((await booking.guest().get(path)).status).toBe(401);
    const res = await (await booking.staff()).get(path);
    expectMatchesOpenApi(res, 'booking', 'getEventsByIdRsvps');
    expect(res.body).toMatchObject({ going: 2, items: [{ name: 'Ana', party_size: 2 }] });
  });
});

describe('GET /events/:id/rsvps?format=csv', () => {
  const HEADER = 'Nombre,Personas,Respondió\r\n';
  const PATH = `/api/v1/events/${EVENT}/rsvps`;
  const list = async (query: object = { format: 'csv' }) => (await booking.staff()).get(PATH).query(query);
  const at = (time: string): Partial<Fakes> => ({ ...event({ capacity: null }), now: () => new Date(time) });

  it('downloads the people in the order of the list, with the time in Madrid and no ids', async () => {
    await signUp({ name: 'Begoña' }, at('2026-07-01T22:30:00.000Z'));
    await signUp({ name: 'Luis', party_size: 3 }, at('2027-01-08T11:00:00.000Z'));
    const res = await list();
    expect(res.status).toBe(200);
    expect(res.headers).toMatchObject({
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': 'attachment; filename="asistentes.csv"',
      'cache-control': 'no-store',
    });
    expect(res.text).toBe(`${HEADER}Luis,3,2027-01-08 12:00\r\nBegoña,2,2026-07-02 00:30\r\n`);
  });

  it('gives only the header when nobody signed up', async () => {
    const res = await list();
    expect(res.status).toBe(200);
    expect(res.text).toBe(HEADER);
  });

  it.each([
    ['=HYPERLINK("http://x.test";"Ana")', `"'=HYPERLINK(""http://x.test"";""Ana"")"`],
    ['＝1+1', "'＝1+1"],
    ['Ana\r\n=1+1,2', '"Ana\r\n=1+1,2"'],
  ])('makes the name %j safe for a spreadsheet', async (name, cell) => {
    expect((await signUp({ name })).status).toBe(201);
    expect((await list()).text).toBe(`${HEADER}${cell},2,2027-01-08 12:00\r\n`);
  });

  it('stays JSON without a format or with json', async () => {
    await signUp();
    const plain = await list({});
    const json = await list({ format: 'json' });
    expectMatchesOpenApi(json, 'booking', 'getEventsByIdRsvps');
    expect(json.body).toMatchObject({ going: 2, items: [{ name: 'Ana', party_size: 2 }] });
    expect(json.body).toEqual(plain.body);
  });

  it('answers 422 to another format', async () => {
    const res = await list({ format: 'xml' });
    expect(code(res)).toEqual([422, 'validation_error']);
    expectMatchesOpenApi(res, 'booking', 'getEventsByIdRsvps');
  });

  it('needs a session with reservations.manage of this venue', async () => {
    const read = (cookie = '') => booking.guest().get(PATH).query({ format: 'csv' }).set('Cookie', cookie);
    expect((await read()).status).toBe(401);
    expect((await read(await booking.cookie(['orders.view']))).status).toBe(403);
    const elsewhere = await booking.cookie(['reservations.manage'], { venue_id: randomUUID() });
    expect((await read(elsewhere)).status).toBe(403);
  });
});
