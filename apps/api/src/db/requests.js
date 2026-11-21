export const countRequests = async (DB, webhookId) => {
	const row = await DB.prepare(`SELECT COUNT(*) AS total FROM webhook_requests WHERE webhook_id = ?`).bind(webhookId).first();
	return row?.total ?? 0;
};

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

// Resolves with the new request id.
export const insertRequest = (DB, { webhookId, method, headers, body, query, ip, userAgent, responseTime }) =>
	DB.prepare(
		`
		INSERT INTO webhook_requests (webhook_id, method, headers, body, query_params, ip_address, user_agent, response_time)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		`,
	)
		.bind(webhookId, method, JSON.stringify(headers), body, JSON.stringify(query), ip, userAgent, responseTime)
		.run()
		.then(({ meta }) => meta?.last_row_id ?? null);
