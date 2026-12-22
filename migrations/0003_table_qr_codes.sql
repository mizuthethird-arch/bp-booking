CREATE TABLE table_qr_codes (
  id              CHAR(36)      NOT NULL PRIMARY KEY,
  table_id        CHAR(36)      NOT NULL,
  token_hash      VARBINARY(64) NOT NULL,
  active          TINYINT(1)    NOT NULL DEFAULT 1,
  rotated_at      DATETIME(3)   NULL,
  created_at      DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  active_table_id CHAR(36) GENERATED ALWAYS AS (IF(active = 1, table_id, NULL)) STORED,
  UNIQUE KEY uq_table_qr_codes_token (token_hash),
  UNIQUE KEY uq_table_qr_codes_active (active_table_id),
  KEY idx_table_qr_codes_table (table_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
