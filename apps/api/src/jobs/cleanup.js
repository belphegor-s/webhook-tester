import { CLEANUP_BATCH_SIZE, CLEANUP_MAX_BATCHES, EXPORT_RECORD_RETENTION_DAYS, STATS_RETENTION_DAYS, retentionDays } from '../config.js';
import { advanceStalledExports, expireExports } from './exports.js';

// Deletes rows matching `where` in batches of CLEANUP_BATCH_SIZE until none are left or the batch budget runs out.
// Whatever is left over is picked up by the next run. Returns the number of rows deleted.
const deleteInBatches = async (DB, table, where, binds) => {
	let deleted = 0;
	for (let i = 0; i < CLEANUP_MAX_BATCHES; i++) {
		const { meta } = await DB.prepare(`DELETE FROM ${table} WHERE id IN (SELECT id FROM ${table} WHERE ${where} LIMIT ?)`)
			.bind(...binds, CLEANUP_BATCH_SIZE)
			.run();
		const changes = meta?.changes ?? 0;
		deleted += changes;
		if (changes < CLEANUP_BATCH_SIZE) break;
	}
	return deleted;
};

// Deletes expired requests in batches and takes each batch off the owning webhooks' request_count.
// RETURNING gives exactly the rows removed, so the counters stay right even if a run stops part-way.
const deleteExpiredRequests = async (DB, days) => {
	// One absolute cutoff for the whole run.
	const cutoff = new Date(Date.now() - days * 86_400_000).toISOString().replace('T', ' ').slice(0, 19);
	let deleted = 0;
	for (let i = 0; i < CLEANUP_MAX_BATCHES; i++) {
		const { results } = await DB.prepare(
			`DELETE FROM webhook_requests WHERE id IN (SELECT id FROM webhook_requests WHERE created_at < ? LIMIT ?) RETURNING webhook_id`,
		)
			.bind(cutoff, CLEANUP_BATCH_SIZE)
			.all();
		if (!results.length) break;

		const perWebhook = new Map();
		for (const { webhook_id: id } of results) perWebhook.set(id, (perWebhook.get(id) ?? 0) + 1);
		await DB.batch(
			[...perWebhook].map(([id, n]) => DB.prepare(`UPDATE webhooks SET request_count = MAX(request_count - ?, 0) WHERE id = ?`).bind(n, id)),
		);

		deleted += results.length;
		if (results.length < CLEANUP_BATCH_SIZE) break;
	}
	return deleted;
};

// Runs from the cron trigger in wrangler.jsonc and from POST /api/admin/cleanup. Each step is independent so one
// failure doesn't skip the rest. Overlapping runs are harmless: deletes are idempotent.
export const runCleanup = async (env, trigger = 'cron') => {
	const { DB } = env;
	const days = retentionDays(env);
	const steps = {
		requests: () => deleteExpiredRequests(DB, days),
		test_requests: () => deleteInBatches(DB, 'test_requests', `created_at < datetime('now', ?)`, [`-${days} days`]),
		stats: () => deleteInBatches(DB, 'webhook_stats', `date < date('now', ?)`, [`-${STATS_RETENTION_DAYS} days`]),
		sessions: () => deleteInBatches(DB, 'sessions', `expires_at <= datetime('now')`, []),
		// Export files past their expiry, then audit records of removed files older than the record retention.
		exports: () => expireExports(env),
		export_records: () =>
			deleteInBatches(DB, 'data_exports', `status IN ('expired', 'deleted') AND created_at < datetime('now', ?)`, [`-${EXPORT_RECORD_RETENTION_DAYS} days`]),
		// Not a deletion: resumes exports whose browser went away, so they still finish.
		export_slices: () => advanceStalledExports(env),
	};

	const started = Date.now();
	const result = { trigger, retention_days: days };
	for (const [name, run] of Object.entries(steps)) {
		try {
			result[name] = await run();
		} catch (err) {
			console.error(`cleanup ${name}`, err);
			result[name] = 'failed';
		}
	}
	result.duration_ms = Date.now() - started;
	result.ran_at = new Date().toISOString();
	console.log('cleanup', JSON.stringify(result));
	return result;
};
