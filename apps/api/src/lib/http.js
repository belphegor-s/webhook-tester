export const jsonResponse = (data, status = 200) =>
	new Response(JSON.stringify(data), {
		status,
		headers: { 'Content-Type': 'application/json' },
	});

export const errorResponse = (message, status) => jsonResponse({ error: message }, status);

// Parses a JSON request body, returning null instead of throwing on malformed input.
export const readJson = async (c) => {
	try {
		return await c.req.json();
	} catch {
		return null;
	}
};

// A filename fragment safe for Content-Disposition: ASCII letters, digits, '-' and '_' only.
export const safeFilename = (text, fallback = 'webhook') => String(text ?? '').replace(/[^a-z0-9_-]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 60) || fallback;

// Requests that only the dashboard itself should make (never a cross-site navigation, form or embed).
export const isCrossSite = (c) => {
	const site = c.req.header('Sec-Fetch-Site');
	return Boolean(site) && site !== 'same-origin' && site !== 'none';
};
