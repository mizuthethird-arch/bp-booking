import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createVenueClient, VenueUnavailable } from '../src/infrastructure/venue-client.js';

const table = { id: 't-4', label: '4', zone_name: 'Terraza', is_active: true };
const getServiceToken = vi.fn();
const venue = createVenueClient({ venueUrl: 'http://venue:3000', getServiceToken });
const answer = (status: number, body: unknown) =>
  vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status }));

beforeEach(() => {
  getServiceToken.mockReset().mockResolvedValue('service-token');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the venue client', () => {
  it('reads a table with a venue.tables service token and a 2 s timeout', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const fetchMock = answer(200, table);
    vi.stubGlobal('fetch', fetchMock);
    expect(await venue.readTable('t-4')).toEqual(table);
    expect(getServiceToken).toHaveBeenCalledWith('venue.tables');
    const [url, options] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://venue:3000/internal/venue/tables/t-4');
    expect(options.headers).toMatchObject({ authorization: 'Bearer service-token' });
    expect(timeout).toHaveBeenCalledWith(2000);
    expect(options.signal).toBe(timeout.mock.results[0]?.value);
  });

  it('encodes the id, so it cannot reach another route of venue', async () => {
    const fetchMock = answer(404, {});
    vi.stubGlobal('fetch', fetchMock);
    await venue.readTable('../rules?a=1');
    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://venue:3000/internal/venue/tables/..%2Frules%3Fa%3D1');
  });

  it('gives an inactive table as it is and null for a 404', async () => {
    vi.stubGlobal('fetch', answer(200, { ...table, is_active: false }));
    expect(await venue.readTable('t-4')).toEqual({ ...table, is_active: false });
    vi.stubGlobal('fetch', answer(404, { error: { code: 'not_found', message: 'x' } }));
    expect(await venue.readTable('t-4')).toBeNull();
  });

  it.each([
    ['a 500', () => answer(500, {})],
    ['a 401', () => answer(401, {})],
    ['a 403', () => answer(403, {})],
    ['a 200 with a bad body', () => answer(200, { id: 't-4' })],
    ['a 200 that is not JSON', () => vi.fn().mockResolvedValue(new Response('<html>'))],
    ['a refused connection', () => vi.fn().mockRejectedValue(new TypeError('fetch failed'))],
    ['a timeout', () => vi.fn().mockRejectedValue(new DOMException('timed out', 'TimeoutError'))],
  ])('throws VenueUnavailable on %s', async (_name, make) => {
    vi.stubGlobal('fetch', make());
    await expect(venue.readTable('t-4')).rejects.toBeInstanceOf(VenueUnavailable);
  });

  it('throws VenueUnavailable when no service token can be had', async () => {
    const fetchMock = answer(200, table);
    vi.stubGlobal('fetch', fetchMock);
    getServiceToken.mockRejectedValue(new Error('identity down'));
    await expect(venue.readTable('t-4')).rejects.toBeInstanceOf(VenueUnavailable);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reads the opening hours with a venue.rules token', async () => {
    const rules = { week: [{ weekday: 1, shifts: [{ opens_at: '20:00', closes_at: '02:00' }] }], closures: [] };
    const fetchMock = answer(200, { ...rules, paused: false });
    vi.stubGlobal('fetch', fetchMock);
    expect(await venue.readRules()).toEqual(rules);
    expect(getServiceToken).toHaveBeenCalledWith('venue.rules');
    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://venue:3000/internal/venue/rules');
    vi.stubGlobal('fetch', answer(404, {}));
    await expect(venue.readRules()).rejects.toBeInstanceOf(VenueUnavailable);
  });

  it.each([
    [true, true, true],
    [true, false, false],
    [false, true, false],
  ])('with accepting %s and open %s it takes orders: %s', async (accepting_orders, open_now, takesOrders) => {
    const fetchMock = answer(200, { accepting_orders, open_now });
    vi.stubGlobal('fetch', fetchMock);
    expect(await venue.takesOrders()).toBe(takesOrders);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://venue:3000/api/v1/venue/public-status');
    expect(getServiceToken).not.toHaveBeenCalled();
  });
});
