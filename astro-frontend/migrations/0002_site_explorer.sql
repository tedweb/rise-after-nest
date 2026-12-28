-- Site Explorer: generalize instant hiding to any public route path
-- Apply locally: npx wrangler d1 migrations apply rise-after-nest-db --local
-- Apply remotely: npx wrangler d1 migrations apply rise-after-nest-db --remote

CREATE TABLE IF NOT EXISTS hidden_routes (
  path TEXT PRIMARY KEY,
  reason TEXT,
  hidden_by TEXT NOT NULL,
  hidden_at TEXT NOT NULL
);

INSERT OR IGNORE INTO hidden_routes (path, reason, hidden_by, hidden_at)
SELECT '/blog/' || LOWER(slug) || '/', reason, hidden_by, hidden_at
FROM hidden_posts;
