import { Hono } from 'hono';
import { errorResponse, jsonResponse, readJson } from '../lib/http.js';
import { paginated, parsePagination } from '../lib/pagination.js';
import { requireAdmin } from '../middleware/auth.js';
import { EXPORT_MAX_ROWS_ADMIN, retentionDays } from '../config.js';
import { runCleanup } from '../jobs/cleanup.js';
import { FilterError, activeFilters, parseFilters } from '../lib/exportFilters.js';
import { DATASETS, FORMATS } from '../db/export.js';
import { listAllExports, publicExport } from '../db/dataExports.js';
import { createExport } from './exports.js';
import { countUsers, getDailyRequests, getTotals, listUsers } from '../db/admin.js';

// Mounted under /api/admin. Platform-wide; the writes are the on-demand cleanup and exports. Non-admins get 404 so the surface isn't advertised.
const admin = new Hono();

admin.use('*', requireAdmin);

const DAILY_DAYS = 14;

// Oldest-first series with a zero for every day without traffic.
const fillDays = (rows, days) => {
	const byDate = new Map(rows.map((r) => [r.date, r.requests]));
	const today = new Date();
	return Array.from({ length: days }, (_, i) => {
		const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - (days - 1 - i)));
		const date = d.toISOString().slice(0, 10);
		return { date, requests: byDate.get(date) ?? 0 };
	});
};

admin.get('/overview', async (c) => {
	try {
		const [totals, daily] = await Promise.all([getTotals(c.env.DB), getDailyRequests(c.env.DB, DAILY_DAYS)]);
		return jsonResponse({ totals, daily: fillDays(daily, DAILY_DAYS), retention_days: retentionDays(c.env) });
	} catch (err) {
		console.error('admin overview', err);
		return errorResponse('Failed to load overview', 500);
	}
});

admin.get('/users', async (c) => {
	const page = parsePagination(c);
	const search = (c.req.query('q') || '').trim().slice(0, 100);
	try {
		const [total, rows] = await Promise.all([countUsers(c.env.DB, search), listUsers(c.env.DB, search, page)]);
		return jsonResponse(paginated(rows, total, page));
	} catch (err) {
		console.error('admin users', err);
		return errorResponse('Failed to load users', 500);
	}
});

// Runs the retention cleanup now instead of waiting for the next 5-minute cron. Returns the deleted counts per table.
admin.post('/cleanup', async (c) => {
	try {
		const result = await runCleanup(c.env, `manual:${c.get('user').login}`);
		return jsonResponse(result);
	} catch (err) {
		console.error('admin cleanup', err);
		return errorResponse('Cleanup failed', 500);
	}
});

// Starts a filtered dump of any dataset, built in R2 (see src/jobs/exports.js).
// Body: { dataset, format?: 'csv' | 'ndjson', max_rows?, from?, to?, owner?, unowned?, webhook?, method?, status?, ip?, q? }
admin.post('/exports', async (c) => {
	const input = (await readJson(c)) ?? {};
	const dataset = String(input.dataset ?? '');
	const ds = Object.hasOwn(DATASETS, dataset) ? DATASETS[dataset] : null;
	if (!ds) return errorResponse(`dataset must be one of: ${Object.keys(DATASETS).join(', ')}`, 400);
	const format = String(input.format ?? 'csv').toLowerCase();
	if (!FORMATS[format]) return errorResponse('format must be csv or ndjson', 400);
	const maxRows = input.max_rows === undefined ? EXPORT_MAX_ROWS_ADMIN : Number(input.max_rows);
	if (!Number.isInteger(maxRows) || maxRows < 1 || maxRows > EXPORT_MAX_ROWS_ADMIN) return errorResponse(`max_rows must be 1 to ${EXPORT_MAX_ROWS_ADMIN}`, 400);

	let filters;
	try {
		const { dataset: _d, format: _f, max_rows: _m, ...rest } = input;
		filters = activeFilters(parseFilters(rest, ds));
	} catch (err) {
		if (err instanceof FilterError) return errorResponse(err.message, 400);
		throw err;
	}

	try {
		const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
		return await createExport(c, {
			scope: 'admin',
			dataset,
			format,
			filters,
			filename: `webhook-tester-${dataset.replace('_', '-')}-${stamp}.${FORMATS[format].ext}`,
			maxRows,
		});
	} catch (err) {
		console.error('admin export', err);
		return errorResponse('Failed to start export', 500);
	}
});

// Every export on the platform (admin and webhook owners'), newest first: the export audit trail.
admin.get('/exports', async (c) => {
	const page = parsePagination(c);
	try {
		const { rows, total } = await listAllExports(c.env.DB, page);
		return jsonResponse(paginated(rows.map(publicExport), total, page));
	} catch (err) {
		console.error('admin exports', err);
		return errorResponse('Failed to load exports', 500);
	}
});

export default admin;
