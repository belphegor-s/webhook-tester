-- Request listing filters by webhook and orders by time. With only the single-column index every page load
-- (and every 5s dashboard poll) read and sorted all of a webhook's rows; the composite index reads just one page.
-- It also covers lookups by webhook_id alone, so the old index is dropped (one less index write per ingest).
CREATE INDEX IF NOT EXISTS idx_webhook_requests_webhook_id_created_at ON webhook_requests(webhook_id, created_at);
DROP INDEX IF EXISTS idx_webhook_requests_webhook_id;
-- idx_webhook_requests_created_at stays: the retention cron deletes by created_at.
-- Daily stats are pruned by date across all webhooks.
CREATE INDEX IF NOT EXISTS idx_webhook_stats_date ON webhook_stats(date);
