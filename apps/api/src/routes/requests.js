import { Hono } from 'hono';
import { EXPORT_CHUNK_SIZE, MAX_EXPORT_ROWS, retentionDays } from '../config.js';
import { errorResponse, jsonResponse } from '../lib/http.js';
import { paginated, parsePagination } from '../lib/pagination.js';
import { sanitizeRequest } from '../lib/sanitize.js';
import { CSV_BOM, csvRow } from '../lib/csv.js';
import { findUserWebhookByEndpoint } from '../db/webhooks.js';
import { listRequests, listRequestsPage } from '../db/requests.js';

// Mounted under /api/webhooks/:endpoint/requests
const requests = new Hono();

requests.get('/', async (c) => {
	const page = parsePagination(c);
	try {
		const webhook = await findUserWebhookByEndpoint(c.env.DB, c.get('user').id, c.req.param('endpoint'));
		if (!webhook) return errorResponse('Webhook not found', 404);

		// The stored counter, not COUNT(*): the dashboard polls this, and counting read every row of the webhook.
		const total = webhook.request_count ?? 0;
		const rows = await listRequests(c.env.DB, webhook.id, page);
		return jsonResponse({ ...paginated(rows.map(sanitizeRequest), total, page), retention_days: retentionDays(c.env) });
	} catch (err) {
		console.error('list requests', err);
		return errorResponse('Failed to fetch webhook requests', 500);
	}
});

const CSV_COLUMNS = ['id', 'received_at', 'method', 'ip_address', 'user_agent', 'response_time_ms', 'status_code', 'query_params', 'headers', 'body'];

// SQLite CURRENT_TIMESTAMP ("YYYY-MM-DD HH:MM:SS", UTC) to ISO 8601 with an explicit zone.
const isoUtc = (value) => (typeof value === 'string' && value.length === 19 ? `${value.replace(' ', 'T')}Z` : value);

const toCsvRow = (row) => {
	const r = sanitizeRequest(row);
	return csvRow([r.id, isoUtc(r.created_at), r.method, r.ip_address, r.user_agent, r.response_time, r.status_code, r.query_params, r.headers, r.body]);
};

const safeFilename = (text) => text.replace(/[^a-z0-9_-]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'webhook';

// Every stored request for one webhook as CSV, newest first, up to MAX_EXPORT_ROWS. Credential headers are
// redacted exactly as in the JSON API. Rows are streamed page by page, so memory stays flat.
requests.get('/export.csv', async (c) => {
	const { DB } = c.env;
	let webhook, total;
	try {
		webhook = await findUserWebhookByEndpoint(DB, c.get('user').id, c.req.param('endpoint'));
		if (!webhook) return errorResponse('Webhook not found', 404);
		total = webhook.request_count ?? 0;
	} catch (err) {
		console.error('export requests', err);
		return errorResponse('Failed to export webhook requests', 500);
	}

	const exported = Math.min(total, MAX_EXPORT_ROWS);
	const encoder = new TextEncoder();
	const { readable, writable } = new TransformStream();
	const writer = writable.getWriter();

	const pump = async () => {
		try {
			await writer.write(encoder.encode(CSV_BOM + csvRow(CSV_COLUMNS)));
			let after = null;
			let sent = 0;
			while (sent < exported) {
				const rows = await listRequestsPage(DB, webhook.id, { after, limit: Math.min(EXPORT_CHUNK_SIZE, exported - sent) });
				if (rows.length === 0) break;
				await writer.write(encoder.encode(rows.map(toCsvRow).join('')));
				sent += rows.length;
				const last = rows[rows.length - 1];
				after = { created_at: last.created_at, id: last.id };
			}
			await writer.close();
		} catch (err) {
			console.error('export requests stream', err);
			await writer.abort(err).catch(() => {});
		}
	};
	c.executionCtx.waitUntil(pump());

	const date = new Date().toISOString().slice(0, 10);
	return new Response(readable, {
		headers: {
			'Content-Type': 'text/csv; charset=utf-8',
			'Content-Disposition': `attachment; filename="${safeFilename(webhook.name)}-requests-${date}.csv"`,
			'Cache-Control': 'no-store',
			'X-Total-Count': String(total),
			'X-Export-Count': String(exported),
			'X-Export-Truncated': String(total > exported),
			'X-Retention-Days': String(retentionDays(c.env)),
			'Access-Control-Expose-Headers': 'Content-Disposition, X-Total-Count, X-Export-Count, X-Export-Truncated, X-Retention-Days',
		},
	});
});

export default requests;
