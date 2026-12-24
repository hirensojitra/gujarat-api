-- Two-step sign-in and the sign-in log. The API makes these itself on first
-- use; run this by hand only if its database user may not create tables.
CREATE TABLE IF NOT EXISTS user_two_factor (
  user_id        TEXT PRIMARY KEY,
  secret_enc     TEXT NOT NULL,
  enabled        BOOLEAN NOT NULL DEFAULT FALSE,
  recovery_hashes TEXT[] NOT NULL DEFAULT '{}',
  last_step      BIGINT NOT NULL DEFAULT 0,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  enabled_at     TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS sign_in_log (
  id         BIGSERIAL PRIMARY KEY,
  user_id    TEXT,
  login_id   TEXT,
  at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  method     TEXT NOT NULL,
  outcome    TEXT NOT NULL,
  device     TEXT,
  ip         TEXT
);
CREATE INDEX IF NOT EXISTS sign_in_log_user_at_idx ON sign_in_log (user_id, at DESC);
CREATE INDEX IF NOT EXISTS sign_in_log_at_idx ON sign_in_log (at DESC);
