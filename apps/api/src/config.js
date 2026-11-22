// Public dashboard origin. Overridden per environment with the APP_URL var (wrangler.jsonc / .dev.vars).
export const DEFAULT_APP_URL = 'https://webhooks.procd.cc';

export const appUrl = (env) => (env?.APP_URL || DEFAULT_APP_URL).replace(/\/+$/, '');

// The dashboard's path on APP_URL; "/" is the public landing page.
export const DASHBOARD_PATH = '/app';

export const CORS_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];
export const CORS_HEADERS = ['Content-Type', 'Authorization', 'x-api-key'];
export const corsOrigins = (env) => ['http://localhost:5173', appUrl(env)];

// Headers masked before stored requests are returned by the API.
export const SENSITIVE_HEADERS = ['authorization', 'x-api-key', 'api-key', 'token', 'authentication'];

export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 100;

export const SESSION_COOKIE = 'wt_session';
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30;

export const OAUTH_STATE_COOKIE = 'wt_oauth_state';
export const OAUTH_STATE_TTL_SECONDS = 60 * 10;
export const OAUTH_CALLBACK_PATH = '/api/auth/github/callback';

// Admin access is granted by verified GitHub email (ADMIN_EMAILS var, comma-separated).
export const isAdmin = (env, user) =>
	Boolean(user?.email) &&
	(env?.ADMIN_EMAILS || '')
		.split(',')
		.map((e) => e.trim().toLowerCase())
		.filter(Boolean)
		.includes(user.email.toLowerCase());

export const API_KEY_PREFIX = 'whk_';
export const MAX_API_KEYS_PER_USER = 20;

// Realtime (SSE): open streams kept per account (tabs, CLI consumers; oldest evicted beyond this), heartbeat
// interval, and max stream age. Streams are recycled so one whose disconnect went unreported can't linger.
export const MAX_STREAMS_PER_USER = 20;
export const STREAM_HEARTBEAT_MS = 20_000;
export const STREAM_MAX_AGE_MS = 10 * 60 * 1000;

// Data retention. Captured requests are deleted by the 5-minute cron (src/jobs/cleanup.js) once they are older than
// REQUEST_RETENTION_DAYS (var, defaults to 7). Daily stats are tiny and kept longer for charts.
export const DEFAULT_REQUEST_RETENTION_DAYS = 7;
export const STATS_RETENTION_DAYS = 90;
export const retentionDays = (env) => {
	const n = parseInt(env?.REQUEST_RETENTION_DAYS ?? '', 10);
	return Number.isFinite(n) && n > 0 ? n : DEFAULT_REQUEST_RETENTION_DAYS;
};

// Cleanup deletes in batches so a large backlog never turns into one long-running statement.
export const CLEANUP_BATCH_SIZE = 5000;
export const CLEANUP_MAX_BATCHES = 40;

// CSV export: rows fetched per D1 query, and the most rows one export returns (newest first).
export const EXPORT_CHUNK_SIZE = 500;
export const MAX_EXPORT_ROWS = 10_000;

// Data exports (src/jobs/exports.js). A file is built in slices: each call reads up to EXPORT_PAGES_PER_SLICE pages of
// EXPORT_PAGE_ROWS rows and writes one R2 object, so no single invocation runs long (Workers Free allows ~10 ms CPU
// and formatting 1,000 rows takes about 8 ms). Pages also stop at EXPORT_PAGE_CHARS: D1 rows go up to 2 MB, and a
// page of large captured bodies must not exhaust Worker memory.
export const EXPORT_PAGE_ROWS = 250;
export const EXPORT_PAGES_PER_SLICE = 2;
export const EXPORT_PAGE_CHARS = 4 * 1024 * 1024;
export const EXPORT_SLICE_CHARS = 8 * 1024 * 1024;
// A slice's lease. A run that dies keeps the export until it lapses; then the cron (or the next poll) resumes it.
export const EXPORT_LEASE_SECONDS = 60;
export const EXPORT_MAX_ATTEMPTS = 3;
// Files are downloadable for this long, then deleted. Records stay for EXPORT_RECORD_RETENTION_DAYS (audit trail).
export const EXPORT_FILE_TTL_DAYS = 7;
export const EXPORT_RECORD_RETENTION_DAYS = 90;
export const EXPORT_MAX_ROWS_WEBHOOK = 100_000;
export const EXPORT_MAX_ROWS_ADMIN = 1_000_000;
export const EXPORT_MAX_RUNNING_PER_USER = 3;
