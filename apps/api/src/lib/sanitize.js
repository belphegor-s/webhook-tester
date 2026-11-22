import { SENSITIVE_HEADERS } from '../config.js';

// Never expose webhook secrets over the API.
export const sanitizeWebhook = (webhook) => {
	if (!webhook) return webhook;
	const { secret, user_id: _userId, ...rest } = webhook;
	return { ...rest, has_secret: Boolean(secret) };
};

// Parses stored request headers and masks credential headers. Malformed JSON yields an empty object.
export const redactedHeaders = (raw) => {
	let headers;
	try {
		headers = JSON.parse(raw || '{}');
	} catch {
		headers = {};
	}
	if (!headers || typeof headers !== 'object' || Array.isArray(headers)) headers = {};

	for (const key of SENSITIVE_HEADERS) {
		if (headers[key]) headers[key] = '<redacted>';
	}
	return headers;
};

export const sanitizeRequest = (request) => ({ ...request, headers: JSON.stringify(redactedHeaders(request.headers)) });
