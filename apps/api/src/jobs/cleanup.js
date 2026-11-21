import { CLEANUP_BATCH_SIZE, CLEANUP_MAX_BATCHES, STATS_RETENTION_DAYS, retentionDays } from '../config.js';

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

// Runs from the cron trigger in wrangler.jsonc and from POST /api/admin/cleanup. Each step is independent so one
// failure doesn't skip the rest. Overlapping runs are harmless: deletes are idempotent.
export const runCleanup = async (env, trigger = 'cron') => {
	const { DB } = env;
	const days = retentionDays(env);
	const steps = {
		requests: () => deleteInBatches(DB, 'webhook_requests', `created_at < datetime('now', ?)`, [`-${days} days`]),
		test_requests: () => deleteInBatches(DB, 'test_requests', `created_at < datetime('now', ?)`, [`-${days} days`]),
		stats: () => deleteInBatches(DB, 'webhook_stats', `date < date('now', ?)`, [`-${STATS_RETENTION_DAYS} days`]),
		sessions: () => deleteInBatches(DB, 'sessions', `expires_at <= datetime('now')`, []),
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
