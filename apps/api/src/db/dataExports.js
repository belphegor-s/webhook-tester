// Records of server-side exports (migration 0005). The file parts live in R2; see src/jobs/exports.js.

import { EXPORT_FILE_TTL_DAYS, EXPORT_LEASE_SECONDS, EXPORT_MAX_ATTEMPTS } from '../config.js';
import { isoUtc } from '../lib/time.js';

const RECORD_COLUMNS = `e.*, w.endpoint AS webhook_endpoint, w.name AS webhook_name, u.login AS requested_by`;
const RECORD_FROM = `data_exports e LEFT JOIN webhooks w ON w.id = e.webhook_id LEFT JOIN users u ON u.id = e.user_id`;

export const insertExport = (DB, { publicId, userId, scope, webhookId, dataset, format, filters, filename, maxRows }) =>
	DB.prepare(
		`
		INSERT INTO data_exports (public_id, user_id, scope, webhook_id, dataset, format, filters, filename, max_rows, expires_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', ?))
		RETURNING *
		`,
	)
		.bind(publicId, userId, scope, webhookId ?? null, dataset, format, JSON.stringify(filters), filename, maxRows, `+${EXPORT_FILE_TTL_DAYS} days`)
		.first();

export const findExport = (DB, publicId) => DB.prepare(`SELECT ${RECORD_COLUMNS} FROM ${RECORD_FROM} WHERE e.public_id = ?`).bind(publicId).first();

export const countRunningExports = async (DB, userId) => {
	const row = await DB.prepare(`SELECT COUNT(*) AS n FROM data_exports WHERE user_id = ? AND status = 'running'`).bind(userId).first();
	return row?.n ?? 0;
};

export const listWebhookExports = async (DB, webhookId, limit = 10) => {
	const { results } = await DB.prepare(`SELECT ${RECORD_COLUMNS} FROM ${RECORD_FROM} WHERE e.webhook_id = ? ORDER BY e.created_at DESC, e.id DESC LIMIT ?`)
		.bind(webhookId, limit)
		.all();
	return results;
};

// Every export on the platform (both scopes), newest first, for the admin history.
export const listAllExports = async (DB, { limit, offset }) => {
	const [{ results }, total] = await Promise.all([
		DB.prepare(`SELECT ${RECORD_COLUMNS} FROM ${RECORD_FROM} ORDER BY e.created_at DESC, e.id DESC LIMIT ? OFFSET ?`).bind(limit, offset).all(),
		DB.prepare(`SELECT COUNT(*) AS n FROM data_exports`).first(),
	]);
	return { rows: results, total: total?.n ?? 0 };
};

// Takes the slice lease when the export is still running and nobody holds it. Resolves with the row, or null.
export const claimExport = (DB, publicId, token) =>
	DB.prepare(
		`
		UPDATE data_exports SET lease_token = ?, lease_until = datetime('now', ?)
		WHERE public_id = ? AND status = 'running' AND (lease_until IS NULL OR lease_until < datetime('now'))
		RETURNING *
		`,
	)
		.bind(token, `+${EXPORT_LEASE_SECONDS} seconds`, publicId)
		.first();

// Records a written slice and releases the lease. A run whose lease lapsed and was taken over changes nothing.
export const saveSlice = (DB, id, token, { cursor, parts, rows, bytes, rowsRead, done, truncated }) =>
	DB.prepare(
		`
		UPDATE data_exports SET
			cursor = ?, parts = ?, rows = ?, bytes = ?, rows_read = rows_read + ?, truncated = ?, attempts = 0, error = NULL,
			status = CASE WHEN ? THEN 'done' ELSE 'running' END,
			completed_at = CASE WHEN ? THEN CURRENT_TIMESTAMP ELSE NULL END,
			lease_token = NULL, lease_until = NULL, updated_at = CURRENT_TIMESTAMP
		WHERE id = ? AND lease_token = ?
		`,
	)
		.bind(cursor ? JSON.stringify(cursor) : null, parts, rows, bytes, rowsRead, truncated ? 1 : 0, done ? 1 : 0, done ? 1 : 0, id, token)
		.run();

// A failed slice releases the lease so it can be retried; after EXPORT_MAX_ATTEMPTS in a row the export fails.
export const failSlice = (DB, id, token, message) =>
	DB.prepare(
		`
		UPDATE data_exports SET
			attempts = attempts + 1, error = ?,
			status = CASE WHEN attempts + 1 >= ? THEN 'failed' ELSE status END,
			lease_token = NULL, lease_until = NULL, updated_at = CURRENT_TIMESTAMP
		WHERE id = ? AND lease_token = ?
		`,
	)
		.bind(String(message).slice(0, 500), EXPORT_MAX_ATTEMPTS, id, token)
		.run();

export const markDownloaded = (DB, id) =>
	DB.prepare(`UPDATE data_exports SET downloads = downloads + 1, last_downloaded_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(id).run();

// Files gone (expired or deleted): the record stays for the audit trail.
export const markFilesRemoved = (DB, ids, status) =>
	DB.prepare(
		`UPDATE data_exports SET status = ?, lease_token = NULL, lease_until = NULL, updated_at = CURRENT_TIMESTAMP WHERE id IN (SELECT value FROM json_each(?))`,
	)
		.bind(status, JSON.stringify(ids))
		.run();

export const listExpiredExports = async (DB, limit) => {
	const { results } = await DB.prepare(
		`SELECT id, public_id, parts FROM data_exports WHERE expires_at <= datetime('now') AND status IN ('running', 'done', 'failed') ORDER BY expires_at LIMIT ?`,
	)
		.bind(limit)
		.all();
	return results;
};

// Running exports nobody is working on (the browser went away, or a run died): the cron resumes them.
export const listStalledExports = async (DB, limit) => {
	const { results } = await DB.prepare(
		`
		SELECT public_id FROM data_exports
		WHERE status = 'running' AND updated_at < datetime('now', '-30 seconds') AND (lease_until IS NULL OR lease_until < datetime('now'))
		ORDER BY updated_at LIMIT ?
		`,
	)
		.bind(limit)
		.all();
	return results.map((r) => r.public_id);
};

export const listWebhookExportFiles = async (DB, webhookId) => {
	const { results } = await DB.prepare(`SELECT public_id, parts FROM data_exports WHERE webhook_id = ?`).bind(webhookId).all();
	return results;
};

const parseJson = (raw, fallback) => {
	try {
		return JSON.parse(raw);
	} catch {
		return fallback;
	}
};

// API shape. Never includes the lease, the cursor or R2 keys.
export const publicExport = (row) =>
	row && {
		id: row.public_id,
		scope: row.scope,
		dataset: row.dataset,
		format: row.format,
		filters: parseJson(row.filters, {}),
		filename: row.filename,
		status: row.status,
		rows: row.rows,
		bytes: row.bytes,
		rows_read: row.rows_read,
		max_rows: row.max_rows,
		truncated: Boolean(row.truncated),
		error: row.status === 'failed' || row.attempts ? row.error : null,
		downloads: row.downloads,
		webhook: row.webhook_id ? { id: row.webhook_id, endpoint: row.webhook_endpoint ?? null, name: row.webhook_name ?? null } : null,
		requested_by: row.requested_by ?? null,
		created_at: isoUtc(row.created_at),
		completed_at: isoUtc(row.completed_at),
		expires_at: isoUtc(row.expires_at),
		last_downloaded_at: isoUtc(row.last_downloaded_at),
		download_url: row.status === 'done' ? `/api/exports/${row.public_id}/download` : null,
	};
