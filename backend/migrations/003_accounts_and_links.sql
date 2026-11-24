-- Day 2: refresh tokens, one-time link codes, and the grants the app role needs for accounts,
-- medicines, schedules and caregiver links.

-- Refresh tokens are stored as SHA-256 hashes. Rotation sets revoked_at on the old token.
CREATE TABLE refresh_tokens (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id),
  token_hash  text UNIQUE NOT NULL,
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- One-time codes for linking a Telegram chat or inviting a caregiver. Stored hashed.
-- A code is redeemed by setting used_at while used_at is NULL and expires_at is in the future.
CREATE TABLE link_codes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id),
  purpose     text NOT NULL CHECK (purpose IN ('telegram_link', 'caregiver_invite')),
  code_hash   text UNIQUE NOT NULL,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- A patient and caregiver can have at most one non-revoked link.
CREATE UNIQUE INDEX caregiver_links_one_live_link
  ON caregiver_links (patient_id, caregiver_id)
  WHERE status <> 'revoked';

GRANT SELECT, INSERT, UPDATE ON users TO medialert_app;
GRANT SELECT, INSERT ON consents TO medialert_app;
GRANT SELECT, INSERT, UPDATE ON caregiver_links TO medialert_app;
GRANT SELECT, INSERT, UPDATE ON medicines TO medialert_app;
GRANT SELECT, INSERT, UPDATE ON schedules TO medialert_app;
GRANT SELECT, INSERT, UPDATE ON inbound_messages TO medialert_app;
GRANT SELECT, INSERT, UPDATE ON refresh_tokens TO medialert_app;
GRANT SELECT, INSERT, UPDATE ON link_codes TO medialert_app;
