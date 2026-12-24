import { loadConfig, type EnvSource } from '@barpraza/service-kit';
import { z } from 'zod';

/** Reads the settings of bp-booking on top of the common ones. */
export function loadBookingConfig(source: EnvSource = process.env) {
  return loadConfig(
    {
      VENUE_ID: z.string().min(1).default('11111111-1111-1111-1111-111111111111'),
      VENUE_URL: z.url(),
      IDENTITY_URL: z.url(),
      CONTENT_URL: z.url().default('http://content:3000'),
      NOTIFY_URL: z.url().default('http://notify:3000'),
      SERVICE_CLIENT_SECRET: z.string().min(1),
      PUBLIC_SITE_URL: z.url(),
      VALKEY_URL: z.url(),
      JWKS_URL: z.url(),
      JWT_ISSUER: z.string().min(1),
      QR_READS_PER_IP_PER_MINUTE: z.coerce.number().int().min(1).default(60),
      BOOKING_WRITES_PER_IP_PER_MINUTE: z.coerce.number().int().min(1).default(10),
      RESERVATION_CAPACITY: z.coerce.number().int().min(1).default(60),
      CUSTOMER_COOKIE: z.string().min(1).default('__Host-bp_c_at'),
      STAFF_COOKIE: z.string().min(1).default('__Host-bp_s_at'),
      CSRF_COOKIE: z.string().min(1).default('__Host-bp_csrf'),
      CSRF_ALLOWED_ORIGINS: z
        .string()
        .min(1)
        .transform((value) => value.split(',').map((origin) => origin.trim())),
    },
    source,
  );
}
