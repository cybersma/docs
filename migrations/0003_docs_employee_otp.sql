-- CyberSMA Docs employee email OTP migration (prefix: docs_)
-- Stores only SHA-256 hashed 6-digit OTP codes with short expiry and rate-limiting metadata.

CREATE TABLE IF NOT EXISTS docs_otp_codes (
  workspace_id TEXT NOT NULL,
  id TEXT NOT NULL,
  email TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, id)
);

CREATE INDEX IF NOT EXISTS docs_idx_otp_ws_email
  ON docs_otp_codes (workspace_id, email, created_at DESC);
