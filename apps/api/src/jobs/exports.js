// Builds export files in R2, one slice per call. A slice claims the export's lease, reads up to
// EXPORT_PAGES_PER_SLICE keyset pages, writes them as object data-exports/<public_id>/<n> and saves the cursor.
// Whoever calls next (the dashboard polling POST /api/exports/:id/run, or the 5-minute cron for exports nobody is
// polling) continues from there. Small exports finish in the first slice, inside the request that created them.

import {
	EXPORT_MAX_ATTEMPTS,
	EXPORT_PAGE_ROWS,
	EXPORT_PAGES_PER_SLICE,
	EXPORT_SLICE_CHARS,
} from '../config.js';
import { DATASETS, FORMATS, exportPage, fileHeader, formatRows } from '../db/export.js';
import { claimExport, failSlice, listExpiredExports, listStalledExports, markFilesRemoved, saveSlice } from '../db/dataExports.js';

export const partKey = (publicId, n) => `data-exports/${publicId}/${String(n).padStart(6, '0')}`;
export const partKeys = (publicId, parts) => Array.from({ length: parts }, (_, n) => partKey(publicId, n));

const encoder = new TextEncoder();

// Runs one slice when the export is running and unclaimed. Resolves true when a slice was written.
export const runExportSlice = async (env, publicId, { pages = EXPORT_PAGES_PER_SLICE } = {}) => {
	const { DB, EXPORTS } = env;
	const token = crypto.randomUUID();
	const job = await claimExport(DB, publicId, token);
	if (!job) return false;

	try {
		const ds = DATASETS[job.dataset];
		if (!ds || !FORMATS[job.format]) throw new Error(`Unsupported export ${job.dataset}/${job.format}`);
		const filters = JSON.parse(job.filters);

		let cursor = job.cursor ? JSON.parse(job.cursor) : null;
		let rows = job.rows;
		let rowsRead = 0;
		let chars = 0;
		let done = false;
		const chunks = job.parts === 0 ? [fileHeader(ds, job.format)] : [];

		for (let i = 0; i < pages && !done && chars < EXPORT_SLICE_CHARS; i += 1) {
			const page = await exportPage(DB, ds, filters, { cursor, limit: Math.min(EXPORT_PAGE_ROWS, job.max_rows - rows) });
			const text = formatRows(ds, job.format, page.rows);
			chunks.push(text);
			chars += text.length;
			rows += page.rows.length;
			rowsRead += page.rowsRead;
			cursor = page.next;
			done = !cursor || rows >= job.max_rows;
		}

		const body = encoder.encode(chunks.join(''));
		let parts = job.parts;
		if (body.byteLength > 0) {
			await EXPORTS.put(partKey(job.public_id, parts), body, { httpMetadata: { contentType: FORMATS[job.format].contentType } });
			parts += 1;
		}
		await saveSlice(DB, job.id, token, { cursor, parts, rows, bytes: job.bytes + body.byteLength, rowsRead, done, truncated: done && Boolean(cursor) });
		if (done) console.log(JSON.stringify({ event: 'export_done', export: job.public_id, scope: job.scope, dataset: job.dataset, rows, bytes: job.bytes + body.byteLength }));
		return true;
	} catch (err) {
		console.error('export slice', job.public_id, err);
		await failSlice(DB, job.id, token, err?.message || 'Export failed').catch((e) => console.error('export fail record', e));
		if (job.attempts + 1 >= EXPORT_MAX_ATTEMPTS) console.log(JSON.stringify({ event: 'export_failed', export: job.public_id, error: String(err?.message) }));
		return false;
	}
};

// Runs slices until the export is no longer running or `maxSlices` is reached. Used right after creating one.
export const runExportSlices = async (env, publicId, maxSlices) => {
	for (let i = 0; i < maxSlices; i += 1) {
		if (!(await runExportSlice(env, publicId))) return;
	}
};

export const deleteExportFiles = async (EXPORTS, files) => {
	const keys = files.flatMap((f) => partKeys(f.public_id, f.parts));
	for (let i = 0; i < keys.length; i += 1000) await EXPORTS.delete(keys.slice(i, i + 1000));
};

// Cron step: resumes exports nobody is polling. Returns how many slices ran.
export const advanceStalledExports = async (env, { exports = 3, slicesEach = 4 } = {}) => {
	let slices = 0;
	for (const publicId of await listStalledExports(env.DB, exports)) {
		for (let i = 0; i < slicesEach; i += 1) {
			if (!(await runExportSlice(env, publicId))) break;
			slices += 1;
		}
	}
	return slices;
};

// Cleanup step: deletes the files of expired exports and marks them expired. Returns how many expired.
export const expireExports = async (env) => {
	let expired = 0;
	for (let batch = 0; batch < 10; batch += 1) {
		const rows = await listExpiredExports(env.DB, 100);
		if (rows.length === 0) break;
		await deleteExportFiles(env.EXPORTS, rows);
		await markFilesRemoved(
			env.DB,
			rows.map((r) => r.id),
			'expired',
		);
		expired += rows.length;
	}
	return expired;
};
