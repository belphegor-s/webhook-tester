// Admin data export: one registry entry per dataset with its columns, sort key and the filters it supports.
// Every page is a keyset query, newest first: (sort, id) < cursor. Nothing here is reachable from tenant routes.
//
// Never exported: webhook secrets (only has_secret), session rows, API key hashes. Credential headers of captured
// requests are redacted exactly as in the dashboard, and the text search skips headers, so it can't be used to
// probe redacted values.

import { EXPORT_PAGE_CHARS } from '../config.js';
import { CSV_BOM, csvRow } from '../lib/csv.js';
import { redactedHeaders } from '../lib/sanitize.js';
import { isoUtc } from '../lib/time.js';

// D1 allows at most 100 bound parameters per statement.
const MAX_BINDS = 90;

const likePattern = (text) => `%${text.replace(/[!%_]/g, (ch) => `!${ch}`)}%`;
const like = (columns, text) => ({
	sql: `(${columns.map((col) => `${col} LIKE ? ESCAPE '!'`).join(' OR ')})`,
	binds: columns.map(() => likePattern(text)),
});

const parseJson = (raw) => {
	if (raw === null || raw === undefined || raw === '') return null;
	try {
		return JSON.parse(raw);
	} catch {
		return raw;
	}
};

const OWNER_ID = `(SELECT id FROM users WHERE login = ? COLLATE NOCASE)`;

// Webhook id from the `webhook` filter: a numeric id or an endpoint.
const webhookMatch = (value) => (/^\d+$/.test(value) ? { sql: 'id = ?', binds: [Number(value)] } : { sql: 'endpoint = ?', binds: [value] });

const statusRange = (status) => {
	if (/^[1-5]xx$/.test(status)) {
		const base = Number(status[0]) * 100;
		return { sql: 'BETWEEN ? AND ?', binds: [base, base + 99] };
	}
	return { sql: '= ?', binds: [Number(status)] };
};

// Filters shared by datasets whose rows belong to a webhook (w = webhooks, joined).
const webhookScoped = (f, { webhookCol }) => {
	const where = [];
	if (f.unowned) where.push({ sql: 'w.user_id IS NULL', binds: [] });
	else if (f.owner) where.push({ sql: `w.user_id = ${OWNER_ID}`, binds: [f.owner] });
	if (f.webhook) {
		const m = webhookMatch(f.webhook);
		where.push({ sql: `${webhookCol} IN (SELECT id FROM webhooks WHERE ${m.sql})`, binds: m.binds });
	}
	return where;
};

const range = (col, f, dateOnly = false) => {
	const where = [];
	const v = (t) => (dateOnly ? t.slice(0, 10) : t);
	if (f.from) where.push({ sql: `${col} >= ?`, binds: [v(f.from)] });
	if (f.to) where.push({ sql: `${col} < ?`, binds: [v(f.to)] });
	return where;
};

export const DATASETS = {
	requests: {
		// webhook_requests is the big table, so it is queried alone (no joins: every joined row counts as a D1 read)
		// and webhook/owner details are looked up once per page in enrich().
		from: (f) =>
			// Without a webhook filter the time index serves the ordering and the scan stops at the page limit.
			// SQLite would otherwise pick the per-webhook index for owner filters and sort every matching row per page.
			f.webhook ? 'webhook_requests r' : 'webhook_requests r INDEXED BY idx_webhook_requests_created_at',
		sort: 'r.created_at',
		id: 'r.id',
		select: 'r.id, r.webhook_id, r.method, r.ip_address, r.status_code, r.response_time, r.created_at',
		// Free-form columns that can be large (D1 rows go up to 2 MB). They come back inline only when small; bigger
		// values are fetched one row at a time, so a page of large bodies can't exhaust Worker memory.
		large: { table: 'webhook_requests', columns: ['body', 'headers', 'query_params', 'user_agent'] },
		filters: ['from', 'to', 'owner', 'unowned', 'webhook', 'method', 'status', 'ip', 'q'],
		where: (f) => {
			const where = range('r.created_at', f);
			if (f.unowned) where.push({ sql: 'r.webhook_id IN (SELECT id FROM webhooks WHERE user_id IS NULL)', binds: [] });
			else if (f.owner) where.push({ sql: `r.webhook_id IN (SELECT id FROM webhooks WHERE user_id = ${OWNER_ID})`, binds: [f.owner] });
			if (f.webhook) {
				const m = webhookMatch(f.webhook);
				where.push({ sql: `r.webhook_id = (SELECT id FROM webhooks WHERE ${m.sql})`, binds: m.binds });
			}
			if (f.method?.length) where.push({ sql: `r.method IN (${f.method.map(() => '?').join(', ')})`, binds: f.method });
			if (f.status) {
				const s = statusRange(f.status);
				where.push({ sql: `r.status_code ${s.sql}`, binds: s.binds });
			}
			if (f.ip) where.push({ sql: 'r.ip_address = ?', binds: [f.ip] });
			if (f.q) where.push(like(['r.body', 'r.query_params', 'r.user_agent'], f.q));
			return where;
		},
		enrich: async (DB, rows) => {
			const ids = [...new Set(rows.map((r) => r.webhook_id))];
			const byId = new Map();
			for (let i = 0; i < ids.length; i += MAX_BINDS) {
				const chunk = ids.slice(i, i + MAX_BINDS);
				const { results } = await DB.prepare(
					`SELECT w.id, w.endpoint, w.name, w.user_id, u.login FROM webhooks w LEFT JOIN users u ON u.id = w.user_id WHERE w.id IN (${chunk.map(() => '?').join(', ')})`,
				)
					.bind(...chunk)
					.all();
				for (const w of results) byId.set(w.id, w);
			}
			return rows.map((r) => ({ ...r, webhook: byId.get(r.webhook_id) ?? null }));
		},
		columns: [
			['id', (r) => r.id],
			['received_at', (r) => isoUtc(r.created_at)],
			['webhook_id', (r) => r.webhook_id],
			['webhook_endpoint', (r) => r.webhook?.endpoint ?? null],
			['webhook_name', (r) => r.webhook?.name ?? null],
			['owner_id', (r) => r.webhook?.user_id ?? null],
			['owner_login', (r) => r.webhook?.login ?? null],
			['method', (r) => r.method],
			['ip_address', (r) => r.ip_address],
			['user_agent', (r) => r.user_agent],
			['response_time_ms', (r) => r.response_time],
			['status_code', (r) => r.status_code],
			['query_params', (r) => r.query_params, (r) => parseJson(r.query_params)],
			['headers', (r) => JSON.stringify(redactedHeaders(r.headers)), (r) => redactedHeaders(r.headers)],
			['body', (r) => r.body],
		],
	},

	webhooks: {
		from: () => 'webhooks w LEFT JOIN users u ON u.id = w.user_id',
		sort: 'w.created_at',
		id: 'w.id',
		select: `w.id, w.endpoint, w.name, w.description, w.user_id, u.login, w.is_active, (w.secret IS NOT NULL AND w.secret != '') AS has_secret,
			w.request_count, w.last_request_at, w.created_at, w.updated_at`,
		filters: ['from', 'to', 'owner', 'unowned', 'webhook', 'q'],
		where: (f) => {
			const where = [...range('w.created_at', f), ...webhookScoped(f, { webhookCol: 'w.id' })];
			if (f.q) where.push(like(['w.name', 'w.endpoint', 'w.description'], f.q));
			return where;
		},
		columns: [
			['id', (r) => r.id],
			['endpoint', (r) => r.endpoint],
			['name', (r) => r.name],
			['description', (r) => r.description],
			['owner_id', (r) => r.user_id],
			['owner_login', (r) => r.login],
			['is_active', (r) => (r.is_active ? 1 : 0), (r) => Boolean(r.is_active)],
			['has_secret', (r) => (r.has_secret ? 1 : 0), (r) => Boolean(r.has_secret)],
			['request_count', (r) => r.request_count],
			['last_request_at', (r) => isoUtc(r.last_request_at)],
			['created_at', (r) => isoUtc(r.created_at)],
			['updated_at', (r) => isoUtc(r.updated_at)],
		],
	},

	users: {
		from: () => 'users u',
		sort: 'u.created_at',
		id: 'u.id',
		select: `u.id, u.github_id, u.login, u.name, u.email, u.avatar_url, u.created_at, u.last_login_at,
			(SELECT COUNT(*) FROM webhooks w WHERE w.user_id = u.id) AS webhooks,
			(SELECT COALESCE(SUM(w.request_count), 0) FROM webhooks w WHERE w.user_id = u.id) AS requests,
			(SELECT MAX(w.last_request_at) FROM webhooks w WHERE w.user_id = u.id) AS last_request_at,
			(SELECT COUNT(*) FROM api_keys k WHERE k.user_id = u.id) AS api_keys`,
		filters: ['from', 'to', 'owner', 'q'],
		where: (f) => {
			const where = range('u.created_at', f);
			if (f.owner) where.push({ sql: 'u.login = ? COLLATE NOCASE', binds: [f.owner] });
			if (f.q) where.push(like(['u.login', 'u.name', 'u.email'], f.q));
			return where;
		},
		columns: [
			['id', (r) => r.id],
			['github_id', (r) => r.github_id],
			['login', (r) => r.login],
			['name', (r) => r.name],
			['email', (r) => r.email],
			['avatar_url', (r) => r.avatar_url],
			['webhooks', (r) => r.webhooks],
			['requests', (r) => r.requests],
			['api_keys', (r) => r.api_keys],
			['last_request_at', (r) => isoUtc(r.last_request_at)],
			['created_at', (r) => isoUtc(r.created_at)],
			['last_login_at', (r) => isoUtc(r.last_login_at)],
		],
	},

	api_keys: {
		from: () => 'api_keys k JOIN users u ON u.id = k.user_id',
		sort: 'k.created_at',
		id: 'k.id',
		select: 'k.id, k.user_id, u.login, k.name, k.prefix, k.last_used_at, k.created_at',
		filters: ['from', 'to', 'owner', 'q'],
		where: (f) => {
			const where = range('k.created_at', f);
			if (f.owner) where.push({ sql: `k.user_id = ${OWNER_ID}`, binds: [f.owner] });
			if (f.q) where.push(like(['k.name', 'k.prefix'], f.q));
			return where;
		},
		columns: [
			['id', (r) => r.id],
			['owner_id', (r) => r.user_id],
			['owner_login', (r) => r.login],
			['name', (r) => r.name],
			['prefix', (r) => r.prefix],
			['last_used_at', (r) => isoUtc(r.last_used_at)],
			['created_at', (r) => isoUtc(r.created_at)],
		],
	},

	stats: {
		from: () => 'webhook_stats s JOIN webhooks w ON w.id = s.webhook_id LEFT JOIN users u ON u.id = w.user_id',
		sort: 's.date',
		id: 's.id',
		select: 's.id, s.date, s.webhook_id, w.endpoint, w.name, w.user_id, u.login, s.total_requests, s.success_requests, s.failed_requests, s.avg_response_time',
		filters: ['from', 'to', 'owner', 'unowned', 'webhook'],
		where: (f) => [...range('s.date', f, true), ...webhookScoped(f, { webhookCol: 's.webhook_id' })],
		columns: [
			['id', (r) => r.id],
			['date', (r) => r.date],
			['webhook_id', (r) => r.webhook_id],
			['webhook_endpoint', (r) => r.endpoint],
			['webhook_name', (r) => r.name],
			['owner_id', (r) => r.user_id],
			['owner_login', (r) => r.login],
			['total_requests', (r) => r.total_requests],
			['success_requests', (r) => r.success_requests],
			['failed_requests', (r) => r.failed_requests],
			['avg_response_time_ms', (r) => r.avg_response_time],
		],
	},
};

const whereSql = (parts) => (parts.length ? `WHERE ${parts.map((p) => p.sql).join(' AND ')}` : '');
const bindsOf = (parts) => parts.flatMap((p) => p.binds);

// Large columns up to this many characters are returned by the page query itself.
const INLINE_CHARS = 32 * 1024;

const largeSelect = (columns) =>
	columns.map((col) => `CASE WHEN length(r.${col}) > ${INLINE_CHARS} THEN NULL ELSE r.${col} END AS ${col}, COALESCE(length(r.${col}), 0) AS __len_${col}`).join(', ');

// Fills in the large columns the page query left out, newest row first, until the page's size budget is spent
// (always at least one row). Returns how many rows of `rows` fit.
const fillLarge = async (DB, { table, columns }, rows) => {
	let chars = 0;
	let reads = 0;
	for (let i = 0; i < rows.length; i += 1) {
		const row = rows[i];
		const size = columns.reduce((sum, col) => sum + row[`__len_${col}`], 0);
		if (i > 0 && chars + size > EXPORT_PAGE_CHARS) return { fit: i, reads };
		chars += size;
		const missing = columns.filter((col) => row[`__len_${col}`] > INLINE_CHARS);
		if (missing.length) {
			const { results, meta } = await DB.prepare(`SELECT ${missing.join(', ')} FROM ${table} WHERE id = ?`).bind(row.id).all();
			reads += meta?.rows_read ?? 0;
			Object.assign(row, results[0] ?? {});
		}
	}
	return { fit: rows.length, reads };
};

// One page, newest first, after `cursor` ([sort, id] of the previous page's last row). Resolves with
// { rows, next, rowsRead }: `next` is the cursor for the following page, or null when this was the last one.
export const exportPage = async (DB, ds, filters, { cursor, limit }) => {
	const parts = [...ds.where(filters), ...(cursor ? [{ sql: `(${ds.sort}, ${ds.id}) < (?, ?)`, binds: cursor }] : [])];
	const columns = [ds.select, `${ds.sort} AS __k`, ...(ds.large ? [largeSelect(ds.large.columns)] : [])].join(', ');
	const { results, meta } = await DB.prepare(`SELECT ${columns} FROM ${ds.from(filters)} ${whereSql(parts)} ORDER BY ${ds.sort} DESC, ${ds.id} DESC LIMIT ?`)
		.bind(...bindsOf(parts), limit + 1)
		.all();
	let rowsRead = meta?.rows_read ?? 0;

	let rows = results.slice(0, limit);
	if (ds.large) {
		const { fit, reads } = await fillLarge(DB, ds.large, rows);
		rowsRead += reads;
		rows = rows.slice(0, fit);
	}
	if (ds.enrich) rows = await ds.enrich(DB, rows);

	const last = rows[rows.length - 1];
	return { rows, next: results.length > rows.length ? [last.__k, last.id] : null, rowsRead };
};

export const FORMATS = {
	csv: { ext: 'csv', contentType: 'text/csv; charset=utf-8' },
	ndjson: { ext: 'ndjson', contentType: 'application/x-ndjson; charset=utf-8' },
};

// The start of a file: a BOM and the header row for CSV (Excel then reads it as UTF-8), nothing for NDJSON.
export const fileHeader = (ds, format) => (format === 'csv' ? CSV_BOM + csvRow(ds.columns.map(([name]) => name)) : '');

// Rows as CSV lines (RFC 4180, formula-like cells guarded) or NDJSON lines (JSON columns parsed).
export const formatRows = (ds, format, rows) =>
	format === 'csv'
		? rows.map((r) => csvRow(ds.columns.map(([, value]) => value(r)))).join('')
		: rows.map((r) => `${JSON.stringify(Object.fromEntries(ds.columns.map(([name, value, json]) => [name, (json ?? value)(r)])))}
`).join('');
