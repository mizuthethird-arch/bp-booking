import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ContentUnavailable, createContentClient } from '../../src/infrastructure/content-client.js';
import { createNotifyClient, type Message } from '../../src/infrastructure/notify-client.js';

const getServiceToken = vi.fn();
const answer = (status: number, body: unknown = {}) =>
  vi.fn().mockImplementation(() => Promise.resolve(new Response(JSON.stringify(body), { status })));

beforeEach(() => {
  getServiceToken.mockReset().mockResolvedValue('service-token');
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the content client', () => {
  const event = { id: 'e', title: 'Gala', starts_at: '2027-01-08T20:00:00.000Z', capacity: 40, rsvp_enabled: true };
  const read = createContentClient('http://content:3000');

  it('reads a published event and null for a 404', async () => {
    const fetchMock = answer(200, event);
    vi.stubGlobal('fetch', fetchMock);
    expect(await read('../a')).toEqual({ starts_at: new Date(event.starts_at), capacity: 40, rsvp_enabled: true });
    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://content:3000/api/v1/events/..%2Fa');
    vi.stubGlobal('fetch', answer(404));
    expect(await read('e')).toBeNull();
  });

  it.each([
    ['a 500', answer(500)],
    ['another body', answer(200, { id: 'e' })],
    ['a refused connection', vi.fn().mockRejectedValue(new TypeError('fetch failed'))],
  ])('throws ContentUnavailable on %s', async (_name, fetchMock) => {
    vi.stubGlobal('fetch', fetchMock);
    await expect(read('e')).rejects.toBeInstanceOf(ContentUnavailable);
  });
});

describe('the notify client', () => {
  const send = createNotifyClient({ notifyUrl: 'http://notify:3000', getServiceToken });
  const message: Message = {
    template: 'waitlist_reopened',
    channel: 'sms',
    to: '+34600123456',
    locale: 'es',
    variables: { url: 'https://bar.test/carta' },
  };

  it('sends the message with a notifications.send token', async () => {
    const fetchMock = answer(200, { message_id: 'm' });
    vi.stubGlobal('fetch', fetchMock);
    expect(await send(message)).toBe('sent');
    expect(getServiceToken).toHaveBeenCalledWith('notifications.send');
    const [url, options] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://notify:3000/internal/notifications');
    expect(JSON.parse(String(options.body))).toEqual(message);
  });

  it.each([
    [409, 'no_device'],
    [422, 'failed'],
    [502, 'failed'],
  ])('reads a %i as %s', async (status, result) => {
    vi.stubGlobal('fetch', answer(status));
    expect(await send(message)).toBe(result);
  });

  it('reads a broken connection as failed', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));
    expect(await send(message)).toBe('failed');
  });
});
