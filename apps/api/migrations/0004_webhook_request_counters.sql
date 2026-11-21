-- Per-webhook counters so the webhook list, the request list and the admin view never scan webhook_requests.
-- Before this, every webhook list load read every stored request twice (COUNT + MAX over a LEFT JOIN): with 41k
-- stored requests that was 82k rows per load, and ~65 loads used up D1's 5M/day free read allowance.
-- Kept current by ingest (+1, sets last_request_at) and the retention cleanup (-n, from DELETE ... RETURNING).
ALTER TABLE webhooks ADD COLUMN request_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE webhooks ADD COLUMN last_request_at DATETIME;

-- One-time backfill from the rows that exist now.
UPDATE webhooks SET
    request_count = (SELECT COUNT(*) FROM webhook_requests r WHERE r.webhook_id = webhooks.id),
    last_request_at = (SELECT MAX(r.created_at) FROM webhook_requests r WHERE r.webhook_id = webhooks.id);
