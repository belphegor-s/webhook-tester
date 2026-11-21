export const WEBHOOK_BASE = import.meta.env.VITE_WEBHOOK_BASE_URL || 'https://hooks.procd.cc';

export const webhookUrl = (endpoint) => `${WEBHOOK_BASE}/webhook/${endpoint}`;

// How long captured requests are kept before the API's 5-minute cleanup deletes them. The dashboard prefers the
// value the API returns (`retention_days`); this fallback is what static pages (landing, privacy, docs) show.
// Keep it in sync with REQUEST_RETENTION_DAYS in apps/api/wrangler.jsonc.
export const REQUEST_RETENTION_DAYS = 7;

export const retentionLabel = (days = REQUEST_RETENTION_DAYS) => `${days} day${days === 1 ? '' : 's'}`;
