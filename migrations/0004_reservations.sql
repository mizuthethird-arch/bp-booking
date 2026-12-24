CREATE TABLE booking_locks (
  name VARCHAR(80) NOT NULL PRIMARY KEY
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE reservations (
  id              CHAR(36)         NOT NULL PRIMARY KEY,
  venue_id        CHAR(36)         NOT NULL,
  status          ENUM('pending', 'confirmed', 'seated', 'no_show', 'cancelled') NOT NULL,
  name            VARCHAR(80)      NOT NULL,
  phone           VARCHAR(20)      NULL,
  party_size      TINYINT UNSIGNED NOT NULL,
  starts_at       DATETIME(3)      NOT NULL,
  zone            ENUM('inside', 'terrace', 'any') NOT NULL,
  table_label     VARCHAR(40)      NULL,
  note            VARCHAR(300)     NULL,
  source          ENUM('web', 'phone', 'whatsapp', 'walk_in') NOT NULL,
  locale          CHAR(2)          NOT NULL,
  sends_sms       TINYINT(1)       NOT NULL,
  notice          ENUM('confirmed', 'cancelled') NULL,
  notice_after    DATETIME(3)      NULL,
  notice_attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
  created_at      DATETIME(3)      NOT NULL,
  KEY idx_reservations_day (venue_id, starts_at),
  KEY idx_reservations_notice (notice, notice_after)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE event_rsvps (
  id              CHAR(36)         NOT NULL PRIMARY KEY,
  venue_id        CHAR(36)         NOT NULL,
  event_id        CHAR(36)         NOT NULL,
  event_starts_at DATETIME(3)      NOT NULL,
  name            VARCHAR(80)      NOT NULL,
  party_size      TINYINT UNSIGNED NOT NULL,
  created_at      DATETIME(3)      NOT NULL,
  KEY idx_event_rsvps_event (event_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE waitlist_entries (
  id           CHAR(36)         NOT NULL PRIMARY KEY,
  venue_id     CHAR(36)         NOT NULL,
  customer_id  CHAR(36)         NULL,
  contact      VARCHAR(254)     NULL,
  channel      ENUM('push', 'sms', 'email') NOT NULL,
  locale       CHAR(2)          NOT NULL,
  notify_after DATETIME(3)      NULL,
  attempts     TINYINT UNSIGNED NOT NULL DEFAULT 0,
  notified_at  DATETIME(3)      NULL,
  created_at   DATETIME(3)      NOT NULL,
  KEY idx_waitlist_waiting (notified_at, notify_after),
  KEY idx_waitlist_customer (customer_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
