import { describe, expect, it } from 'vitest';
import { loadBookingConfig } from '../src/config.js';

const base = {
  SERVICE_NAME: 'bp-booking',
  DB_HOST: 'mysql',
  DB_NAME: 'booking',
  DB_USER: 'booking',
  DB_PASSWORD: 'secret',
  RABBITMQ_URL: 'amqp://booking:booking@rabbitmq:5672/bp',
  VENUE_URL: 'http://venue:3000',
  IDENTITY_URL: 'http://identity:3000',
  CONTENT_URL: 'http://content:3000',
  NOTIFY_URL: 'http://notify:3000',
  SERVICE_CLIENT_SECRET: 'client-secret',
  PUBLIC_SITE_URL: 'https://public.bp.localhost',
  VALKEY_URL: 'redis://valkey:6379',
  JWKS_URL: 'http://identity:3000/.well-known/jwks.json',
  JWT_ISSUER: 'https://identity.barpraza.test',
  CSRF_ALLOWED_ORIGINS: 'https://bp.localhost, https://other.localhost',
};

describe('loadBookingConfig', () => {
  it('reads the settings, splits the allowed origins and has the cookie, venue and limit defaults', () => {
    const config = loadBookingConfig(base);
    expect(config).toMatchObject({
      VENUE_URL: 'http://venue:3000',
      IDENTITY_URL: 'http://identity:3000',
      SERVICE_CLIENT_SECRET: 'client-secret',
      PUBLIC_SITE_URL: 'https://public.bp.localhost',
      VENUE_ID: '11111111-1111-1111-1111-111111111111',
      STAFF_COOKIE: '__Host-bp_s_at',
      CSRF_COOKIE: '__Host-bp_csrf',
      CUSTOMER_COOKIE: '__Host-bp_c_at',
      QR_READS_PER_IP_PER_MINUTE: 60,
      BOOKING_WRITES_PER_IP_PER_MINUTE: 10,
      RESERVATION_CAPACITY: 60,
    });
    expect(config.CSRF_ALLOWED_ORIGINS).toEqual(['https://bp.localhost', 'https://other.localhost']);
  });

  it('takes another limit of QR reads, but not 0', () => {
    expect(loadBookingConfig({ ...base, QR_READS_PER_IP_PER_MINUTE: '5' }).QR_READS_PER_IP_PER_MINUTE).toBe(5);
    expect(() => loadBookingConfig({ ...base, QR_READS_PER_IP_PER_MINUTE: '0' })).toThrow(/QR_READS_PER_IP_PER_MINUTE/);
  });

  it.each([
    'VENUE_URL',
    'IDENTITY_URL',
    'CONTENT_URL',
    'NOTIFY_URL',
    'SERVICE_CLIENT_SECRET',
    'PUBLIC_SITE_URL',
    'VALKEY_URL',
    'JWKS_URL',
    'JWT_ISSUER',
    'CSRF_ALLOWED_ORIGINS',
  ])('refuses a missing %s', (name) => {
    expect(() => loadBookingConfig({ ...base, [name]: undefined })).toThrow(new RegExp(name));
  });
});
