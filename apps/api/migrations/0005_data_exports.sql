-- Server-side exports. Each row records who exported what (scope, dataset, filters) and where the file is: parts
-- data-exports/<public_id>/<n> in the EXPORTS R2 bucket. Files are built a slice at a time (see src/jobs/exports.js)
-- and deleted when expires_at passes; the row stays as an audit record until the retention cleanup prunes it.
CREATE TABLE IF NOT EXISTS data_exports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    public_id TEXT NOT NULL UNIQUE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, -- who asked for it
    scope TEXT NOT NULL,                                              -- 'webhook' (owner, one webhook) | 'admin'
    webhook_id INTEGER REFERENCES webhooks(id) ON DELETE CASCADE,     -- set for 'webhook' scope
    dataset TEXT NOT NULL,                                            -- requests | webhooks | users | api_keys | stats
    format TEXT NOT NULL,                                             -- csv | ndjson
    filters TEXT NOT NULL DEFAULT '{}',                               -- JSON, as validated
    filename TEXT NOT NULL,
    max_rows INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'running',                           -- running | done | failed | expired | deleted
    cursor TEXT,                                                      -- keyset position, JSON [sort, id]
    parts INTEGER NOT NULL DEFAULT 0,
    rows INTEGER NOT NULL DEFAULT 0,
    bytes INTEGER NOT NULL DEFAULT 0,
    rows_read INTEGER NOT NULL DEFAULT 0,                             -- D1 rows the export has read so far
    truncated INTEGER NOT NULL DEFAULT 0,                             -- stopped at max_rows with rows left
    attempts INTEGER NOT NULL DEFAULT 0,                              -- consecutive failed slices
    error TEXT,
    lease_token TEXT,                                                 -- held by the run building the next slice
    lease_until DATETIME,
    downloads INTEGER NOT NULL DEFAULT 0,
    last_downloaded_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    completed_at DATETIME,
    expires_at DATETIME NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_data_exports_user_id_created_at ON data_exports(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_data_exports_webhook_id_created_at ON data_exports(webhook_id, created_at);
CREATE INDEX IF NOT EXISTS idx_data_exports_status_updated_at ON data_exports(status, updated_at);
CREATE INDEX IF NOT EXISTS idx_data_exports_expires_at ON data_exports(expires_at);
CREATE INDEX IF NOT EXISTS idx_data_exports_created_at ON data_exports(created_at);
