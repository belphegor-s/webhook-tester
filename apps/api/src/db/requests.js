
export const listRequests = async (DB, webhookId, { limit, offset }) => {
	const { results } = await DB.prepare(
		`
		SELECT * FROM webhook_requests
		WHERE webhook_id = ?
		ORDER BY created_at DESC, id DESC
		LIMIT ? OFFSET ?
		`,
	)
		.bind(webhookId, limit, offset)
		.all();
	return results;
};

// One keyset page for the CSV export, newest first. `after` is the last row of the previous page ({ created_at, id }).
// Served straight from idx_webhook_requests_webhook_id_created_at, so each page reads only its own rows.
export const listRequestsPage = async (DB, webhookId, { after, limit }) => {
	const stmt = after
		? DB.prepare(
				`
				SELECT * FROM webhook_requests
				WHERE webhook_id = ? AND (created_at, id) < (?, ?)
				ORDER BY created_at DESC, id DESC
				LIMIT ?
				`,
			).bind(webhookId, after.created_at, after.id, limit)
		: DB.prepare(`SELECT * FROM webhook_requests WHERE webhook_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`).bind(webhookId, limit);
	const { results } = await stmt.all();
	return results;
};

// Stores a delivery, bumps the webhook's counters and today's stats in one batch (one round trip, atomic).
// Resolves with the new request id.
export const insertRequest = async (DB, { webhookId, method, headers, body, query, ip, userAgent, responseTime }) => {
	const date = new Date().toISOString().slice(0, 10);
	const [inserted] = await DB.batch([
		DB.prepare(
			`
			INSERT INTO webhook_requests (webhook_id, method, headers, body, query_params, ip_address, user_agent, response_time)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?)
			`,
		).bind(webhookId, method, JSON.stringify(headers), body, JSON.stringify(query), ip, userAgent, responseTime),
		DB.prepare(`UPDATE webhooks SET request_count = request_count + 1, last_request_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(webhookId),
		DB.prepare(
			`
			INSERT INTO webhook_stats (webhook_id, date, total_requests, success_requests)
			VALUES (?, ?, 1, 1)
			ON CONFLICT(webhook_id, date) DO UPDATE SET
				total_requests = total_requests + 1,
				success_requests = success_requests + 1
			`,
		).bind(webhookId, date),
	]);
	return inserted?.meta?.last_row_id ?? null;
};
