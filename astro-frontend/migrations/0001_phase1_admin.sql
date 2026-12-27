-- Phase 1 Admin Backend schema for Rise After Nest
-- Apply locally: npx wrangler d1 migrations apply rise-after-nest-db --local
-- Apply remotely: npx wrangler d1 migrations apply rise-after-nest-db --remote

CREATE TABLE IF NOT EXISTS roles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  alias_local_part TEXT NOT NULL UNIQUE,
  target_email TEXT,
  cf_destination_id TEXT,
  verification_status TEXT NOT NULL DEFAULT 'unassigned'
    CHECK (verification_status IN ('unassigned', 'pending', 'verified', 'error')),
  verification_error TEXT,
  verification_checked_at TEXT,
  forwarding_enabled INTEGER NOT NULL DEFAULT 1 CHECK (forwarding_enabled IN (0, 1)),
  permissions_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_roles_target_email ON roles (target_email);

-- Metadata-only inbound email log (message bodies are never stored)
CREATE TABLE IF NOT EXISTS email_logs (
  id TEXT PRIMARY KEY,
  from_address TEXT NOT NULL,
  to_address TEXT NOT NULL,
  role_id TEXT,
  role_name TEXT,
  target_email TEXT,
  subject TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL
    CHECK (status IN ('forwarded', 'rejected_unmapped', 'rejected_unassigned', 'rejected_unverified', 'rejected_disabled', 'error')),
  error_message TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_email_logs_created_at ON email_logs (created_at DESC);

-- Instant reversible post visibility overrides across Sanity and Markdown stories
CREATE TABLE IF NOT EXISTS hidden_posts (
  slug TEXT PRIMARY KEY,
  reason TEXT,
  hidden_by TEXT NOT NULL,
  hidden_at TEXT NOT NULL
);
