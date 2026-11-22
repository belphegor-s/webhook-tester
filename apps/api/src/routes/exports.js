import { Hono } from 'hono';
import { EXPORT_MAX_RUNNING_PER_USER, isAdmin } from '../config.js';
import { generateEndpoint } from '../lib/endpoint.js';
import { errorResponse, isCrossSite, jsonResponse } from '../lib/http.js';
import { FORMATS } from '../db/export.js';
import { countRunningExports, findExport, insertExport, markDownloaded, markFilesRemoved, publicExport } from '../db/dataExports.js';
import { deleteExportFiles, partKey, runExportSlice, runExportSlices } from '../jobs/exports.js';

// Slices run inside the request that creates an export, so small exports are ready in the response.
const INLINE_SLICES = 2;

// Creates an export record and builds its first slices. Shared by the webhook and admin routes.
export const createExport = async (c, { scope, webhookId = null, dataset, format, filters, filename, maxRows }) => {
	const user = c.get('user');
	if ((await countRunningExports(c.env.DB, user.id)) >= EXPORT_MAX_RUNNING_PER_USER) {
		return errorResponse(`At most ${EXPORT_MAX_RUNNING_PER_USER} exports can run at once. Wait for one to finish.`, 429);
	}
	const row = await insertExport(c.env.DB, { publicId: generateEndpoint(), userId: user.id, scope, webhookId, dataset, format, filters, filename, maxRows });
	console.log(JSON.stringify({ event: 'export_created', export: row.public_id, scope, by: user.login, auth: c.get('authType'), dataset, format, filters, max_rows: maxRows }));
	await runExportSlices(c.env, row.public_id, INLINE_SLICES);
	return jsonResponse(publicExport(await findExport(c.env.DB, row.public_id)), 201);
};

// Mounted under /api/exports. An export is visible to the account that made it; admin-scope exports additionally
// need that account to still be an admin with a dashboard session. Anything else is a 404.
const exportsRoute = new Hono();

const canAccess = (c, row) => {
	const user = c.get('user');
	const admin = c.get('authType') === 'session' && isAdmin(c.env, user);
	if (row.scope === 'admin') return admin;
	return row.user_id === user.id || admin;
};

const load = async (c) => {
	const row = await findExport(c.env.DB, c.req.param('id'));
	return row && canAccess(c, row) ? row : null;
};

exportsRoute.get('/:id', async (c) => {
	try {
		const row = await load(c);
		return row ? jsonResponse(publicExport(row)) : errorResponse('Export not found', 404);
	} catch (err) {
		console.error('get export', err);
		return errorResponse('Failed to load export', 500);
	}
});

// Builds the next slice. `advanced` is false when another run holds the lease (poll again shortly) or the export
// is no longer running.
exportsRoute.post('/:id/run', async (c) => {
	try {
		const row = await load(c);
		if (!row) return errorResponse('Export not found', 404);
		const advanced = row.status === 'running' ? await runExportSlice(c.env, row.public_id) : false;
		return jsonResponse({ ...publicExport(advanced ? await findExport(c.env.DB, row.public_id) : row), advanced });
	} catch (err) {
		console.error('run export', err);
		return errorResponse('Failed to continue export', 500);
	}
});

const contentDisposition = (filename) => `attachment; filename="${filename.replace(/[^\x20-\x7e]|["\\]/g, '_')}"`;

// Streams the file's parts in order with an exact Content-Length, so the browser saves it straight to disk.
exportsRoute.get('/:id/download', async (c) => {
	if (isCrossSite(c)) return errorResponse('Forbidden', 403);
	let row;
	try {
		row = await load(c);
	} catch (err) {
		console.error('download export', err);
		return errorResponse('Failed to load export', 500);
	}
	if (!row) return errorResponse('Export not found', 404);
	if (row.status === 'expired' || row.status === 'deleted') return errorResponse('This export has expired. Create a new one.', 410);
	if (row.status !== 'done') return errorResponse('This export is not ready yet', 409);

	const headers = {
		'Content-Type': FORMATS[row.format].contentType,
		'Content-Disposition': contentDisposition(row.filename),
		'Content-Length': String(row.bytes),
		'Cache-Control': 'no-store',
		'X-Content-Type-Options': 'nosniff',
	};
	c.executionCtx.waitUntil(markDownloaded(c.env.DB, row.id).catch((err) => console.error('mark downloaded', err)));
	console.log(JSON.stringify({ event: 'export_download', export: row.public_id, scope: row.scope, by: c.get('user').login, bytes: row.bytes }));

	if (row.parts === 0) return new Response(null, { headers: { ...headers, 'Content-Length': '0' } });
	const { EXPORTS } = c.env;
	if (row.parts === 1) {
		const obj = await EXPORTS.get(partKey(row.public_id, 0));
		if (!obj) return errorResponse('Export file is missing', 410);
		return new Response(obj.body, { headers: { ...headers, 'Content-Length': String(obj.size) } });
	}

	// The first part is fetched before responding, so a missing file is a clean 410 instead of a broken download.
	const first = await EXPORTS.get(partKey(row.public_id, 0));
	if (!first) return errorResponse('Export file is missing', 410);
	const { readable, writable } = new FixedLengthStream(row.bytes);
	const pump = async () => {
		try {
			await first.body.pipeTo(writable, { preventClose: true });
			for (let n = 1; n < row.parts; n += 1) {
				const obj = await EXPORTS.get(partKey(row.public_id, n));
				if (!obj) throw new Error(`missing part ${n}`);
				await obj.body.pipeTo(writable, { preventClose: true });
			}
			await writable.close();
		} catch (err) {
			console.error('export download stream', row.public_id, err);
			await writable.abort(err).catch(() => {});
		}
	};
	c.executionCtx.waitUntil(pump());
	return new Response(readable, { headers });
});

// Deletes the file now; the record stays (status 'deleted') for the audit trail.
exportsRoute.delete('/:id', async (c) => {
	try {
		const row = await load(c);
		if (!row) return errorResponse('Export not found', 404);
		if (row.status !== 'expired' && row.status !== 'deleted') {
			await deleteExportFiles(c.env.EXPORTS, [row]);
			await markFilesRemoved(c.env.DB, [row.id], 'deleted');
		}
		return jsonResponse(publicExport(await findExport(c.env.DB, row.public_id)));
	} catch (err) {
		console.error('delete export', err);
		return errorResponse('Failed to delete export', 500);
	}
});

export default exportsRoute;
