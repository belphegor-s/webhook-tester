export const listStats = async (DB, webhookId, { days, limit, offset }) => {
	const { results } = await DB.prepare(
		`
		SELECT * FROM webhook_stats
		WHERE webhook_id = ?
		AND date >= date('now', ?)
		ORDER BY date DESC
		LIMIT ? OFFSET ?
		`,
	)
		.bind(webhookId, `-${days} days`, limit, offset)
		.all();
	return results;
};
