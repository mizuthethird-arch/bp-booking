import { randomUUID } from 'node:crypto';
import { expectMatchesOpenApi } from '@barpraza/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SendMessage } from '../src/infrastructure/notify-client.js';
import { VenueUnavailable } from '../src/infrastructure/venue-client.js';
import { NOW } from './fixtures.js';
import { testServices, type Fakes } from './helpers.js';
import { startBooking, type Booking } from './setup.js';

const CUSTOMER = '55555555-5555-4555-8555-555555555551';

let booking: Booking;
let time = NOW;
const send = vi.fn<SendMessage>();
const open = { takesOrders: () => Promise.resolve(true) };

beforeAll(async () => {
  booking = await startBooking();
});
afterAll(() => booking.stop());
beforeEach(async () => {
  time = NOW;
  send.mockReset().mockResolvedValue('sent');
  await booking.clean();
});

const join = (body: object = {}, fakes?: Partial<Fakes>, cookie = '') =>
  booking
    .guest(fakes)
    .post('/api/v1/waitlist')
    .set('Cookie', cookie)
    .send({ consent: true, ...body });
const customerCookie = async () => `__Host-bp_c_at=${await booking.identity.signCustomer(CUSTOMER)}`;
const service = (fakes: Partial<Fakes> = open) =>
  testServices(booking.pool, { send, now: () => time, ...fakes }).waitlist;
const list = async () => (await booking.staff()).get('/api/v1/waitlist');
const code = (res: { status: number; body: { error?: { code: string } } }) => [res.status, res.body.error?.code];

describe('POST /waitlist', () => {
  it.each([
    ['600 123 456', 'sms'],
    ['ana@example.test', 'email'],
  ])('takes %s of a guest as %s', async (contact, channel) => {
    const res = await join({ contact });
    expect(res.status).toBe(201);
    expectMatchesOpenApi(res, 'booking', 'postWaitlist');
    expect(res.body.channel).toBe(channel);
  });

  it('keeps one entry for the same contact and for the same customer', async () => {
    const first = await join({ contact: '600123456' });
    expect((await join({ contact: '+34 600 123 456' })).body).toEqual(first.body);
    const cookie = await customerCookie();
    const mine = await join({}, {}, cookie);
    expect(mine.body.channel).toBe('push');
    expect((await join({ contact: '600123456' }, {}, cookie)).body).toEqual(mine.body);
    expect((await list()).body.waiting).toBe(2);
  });

  it('takes an expired customer session as a guest', async () => {
    expect((await join({ contact: '600123456' }, {}, '__Host-bp_c_at=old')).body.channel).toBe('sms');
    expect(code(await join({}, {}, '__Host-bp_c_at=old'))).toEqual([422, 'validation_error']);
  });

  it.each([{ consent: false }, { contact: 'nope' }, {}, { contact: '600123456', name: 'Ana' }])(
    'answers 422 to %j',
    async (body) => {
      const res = await join(body);
      expect(code(res)).toEqual([422, 'validation_error']);
      expectMatchesOpenApi(res, 'booking', 'postWaitlist');
    },
  );

  it('answers 409 when the bar already takes orders and 503 when nobody knows', async () => {
    const opened = await join({ contact: '600123456' }, open);
    expect(code(opened)).toEqual([409, 'orders_open']);
    expectMatchesOpenApi(opened, 'booking', 'postWaitlist');
    const down = { takesOrders: () => Promise.reject(new VenueUnavailable()) };
    expect(code(await join({ contact: '600123456' }, down))).toEqual([503, 'venue_unavailable']);
  });
});

describe('the notice of the waitlist', () => {
  it('goes out once to everyone when the bar takes orders', async () => {
    await join({ contact: '600123456', locale: 'gl' });
    await join({ contact: 'ana@example.test' });
    await service({ takesOrders: () => Promise.resolve(false) }).notifyIfOpen();
    expect(send).not.toHaveBeenCalled();
    await Promise.all([service().notifyIfOpen(), service().notifyIfOpen()]);
    await service().notifyIfOpen();
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledWith({
      template: 'waitlist_reopened',
      channel: 'sms',
      to: '+34600123456',
      locale: 'gl',
      variables: { url: 'https://public.bp.localhost/carta' },
    });
    expect(send.mock.calls.map(([message]) => message.channel).sort()).toEqual(['email', 'sms']);
  });

  it('does not ask the venue while nobody waits', async () => {
    const takesOrders = vi.fn();
    await service({ takesOrders }).notifyIfOpen();
    expect(takesOrders).not.toHaveBeenCalled();
  });

  it('is a push for a customer, or their contact when they have no device', async () => {
    const cookie = await customerCookie();
    await join({ contact: 'ana@example.test' }, {}, cookie);
    send.mockResolvedValueOnce('no_device');
    expect(await service().notifyAll()).toEqual({ notified: 1, failed: 0 });
    expect(send.mock.calls.map(([message]) => [message.channel, message.to])).toEqual([
      ['push', CUSTOMER],
      ['email', 'ana@example.test'],
    ]);
  });

  it('fails for a customer without a device and without a contact', async () => {
    await join({}, {}, await customerCookie());
    send.mockResolvedValue('no_device');
    expect(await service().notifyAll()).toEqual({ notified: 0, failed: 1 });
    expect(send).toHaveBeenCalledOnce();
  });

  it('is tried again two minutes later, up to three times', async () => {
    await join({ contact: '600123456' });
    send.mockResolvedValue('failed');
    for (let minute = 0; minute < 10; minute += 1) {
      time = new Date(NOW.getTime() + minute * 60_000);
      await service().notifyIfOpen();
    }
    expect(send).toHaveBeenCalledTimes(3);
  });
});

describe('the waitlist of the staff', () => {
  it('shows masked contacts, and who was notified', async () => {
    await join({ contact: '600123456' });
    await join({}, {}, await customerCookie());
    const res = await list();
    expectMatchesOpenApi(res, 'booking', 'getWaitlist');
    expect(res.body.waiting).toBe(2);
    const contacts = (res.body.items as { contact: string }[]).map(({ contact }) => contact);
    expect(contacts.sort()).toEqual(['', '••• 456']);
    const notified = await (await booking.staff({ send })).post('/api/v1/waitlist/notify');
    expectMatchesOpenApi(notified, 'booking', 'postWaitlistNotify');
    expect(notified.body).toEqual({ notified: 2, failed: 0 });
    const after = (await list()).body;
    expect(after.waiting).toBe(0);
    expect(after.items).toHaveLength(2);
    expect(after.items[0].notified_at).toEqual(expect.any(String));
  });

  it('needs reservations.manage and, to notify, the CSRF header', async () => {
    const guest = booking.guest();
    expect((await guest.get('/api/v1/waitlist')).status).toBe(401);
    const cookie = await booking.cookie(['orders.view']);
    expect((await guest.get('/api/v1/waitlist').set('Cookie', cookie)).status).toBe(403);
    const mine = await booking.cookie(['reservations.manage']);
    expect(code(await guest.post('/api/v1/waitlist/notify').set('Cookie', mine))).toEqual([403, 'csrf']);
  });

  it('counts those who wait in the day of the reservations', async () => {
    await join({ contact: `${randomUUID().slice(0, 8)}@example.test` });
    const res = await (await booking.staff()).get('/api/v1/reservations?date=2027-01-08');
    expect(res.body.waiting).toBe(1);
  });
});
