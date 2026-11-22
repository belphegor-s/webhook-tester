import { Hono } from 'hono';
import { EXPORT_MAX_ROWS_WEBHOOK } from '../config.js';
import { FilterError, activeFilters, parseFilters } from '../lib/exportFilters.js';
import { errorResponse, jsonResponse, readJson, safeFilename } from '../lib/http.js';
import { FORMATS } from '../db/export.js';
import { listWebhookExports, publicExport } from '../db/dataExports.js';
import { findUserWebhookByEndpoint } from '../db/webhooks.js';
import { createExport } from './exports.js';

// Mounted under /api/webhooks/:endpoint/exports. A webhook owner's exports of its stored requests, built in R2.
const webhookExports = new Hono();

// The requests-dataset filters an owner may set; the webhook itself is fixed by the path.
const WEBHOOK_FILTERS = { filters: ['from', 'to', 'method', 'status', 'ip', 'q'] };

// Body: { format?: 'csv' | 'ndjson', from?, to?, method?, status?, ip?, q? } (filters as in the admin export).
webhookExports.post('/', async (c) => {
	const input = (await readJson(c)) ?? {};
	const format = String(input.format ?? 'csv').toLowerCase();
	if (!FORMATS[format]) return errorResponse('format must be csv or ndjson', 400);

	let filters;
	try {
		const { format: _format, ...rest } = input;
		filters = parseFilters(rest, WEBHOOK_FILTERS);
	} catch (err) {
		if (err instanceof FilterError) return errorResponse(err.message, 400);
		throw err;
	}

	try {
		const webhook = await findUserWebhookByEndpoint(c.env.DB, c.get('user').id, c.req.param('endpoint'));
		if (!webhook) return errorResponse('Webhook not found', 404);
		const date = new Date().toISOString().slice(0, 10);
		return await createExport(c, {
			scope: 'webhook',
			webhookId: webhook.id,
			dataset: 'requests',
			format,
			filters: { ...activeFilters(filters), webhook: String(webhook.id) },
			filename: `${safeFilename(webhook.name)}-requests-${date}.${FORMATS[format].ext}`,
			maxRows: EXPORT_MAX_ROWS_WEBHOOK,
		});
	} catch (err) {
		console.error('create webhook export', err);
		return errorResponse('Failed to start export', 500);
	}
});

webhookExports.get('/', async (c) => {
	try {
		const webhook = await findUserWebhookByEndpoint(c.env.DB, c.get('user').id, c.req.param('endpoint'));
		if (!webhook) return errorResponse('Webhook not found', 404);
		const rows = await listWebhookExports(c.env.DB, webhook.id);
		return jsonResponse({ data: rows.map(publicExport) });
	} catch (err) {
		console.error('list webhook exports', err);
		return errorResponse('Failed to load exports', 500);
	}
});

export default webhookExports;
