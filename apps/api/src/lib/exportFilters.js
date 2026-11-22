import { sqliteUtc } from './time.js';

// Validates export filters (query string or JSON body) for one dataset of src/db/export.js. Throws FilterError
// with a message meant for the caller. Timestamps come back in the stored format, so they compare as text.
//
//   from, to  UTC date (YYYY-MM-DD, `to` inclusive) or ISO timestamp (`to` exclusive)
//   owner     GitHub login (case-insensitive)      unowned  1 = only webhooks without an owner
//   webhook   webhook endpoint or numeric id        method   comma list, e.g. POST,PUT
//   status    exact code (404) or class (4xx)       ip       exact sender IP
//   q         text search (requests: body, query string, user agent; never headers)

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
const LOGIN = /^[a-z\d](?:[a-z\d-]{0,38})$/i;
const IP = /^[0-9a-f.:]{2,45}$/i;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const ISO = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;

export class FilterError extends Error {}

// A date-only `to` covers that whole day, so it becomes the next midnight (exclusive).
const parseTime = (value, name, { endOfDay = false } = {}) => {
	if (!value) return null;
	if (!DATE_ONLY.test(value) && !ISO.test(value)) throw new FilterError(`${name} must be YYYY-MM-DD or an ISO 8601 timestamp`);
	const dateOnly = DATE_ONLY.test(value);
	const hasZone = /Z|[+-]\d{2}:?\d{2}$/.test(value);
	const date = new Date(dateOnly ? `${value}T00:00:00Z` : hasZone ? value.replace(' ', 'T') : `${value.replace(' ', 'T')}Z`);
	if (Number.isNaN(date.getTime())) throw new FilterError(`${name} is not a valid date`);
	if (dateOnly && endOfDay) date.setUTCDate(date.getUTCDate() + 1);
	return sqliteUtc(date);
};

export const parseFilters = (input, ds) => {
	const raw = (name) => (input?.[name] === undefined || input[name] === null ? '' : String(input[name])).trim();
	const f = {
		from: parseTime(raw('from'), 'from'),
		to: parseTime(raw('to'), 'to', { endOfDay: true }),
		owner: raw('owner'),
		unowned: ['1', 'true'].includes(raw('unowned').toLowerCase()),
		webhook: raw('webhook'),
		method: raw('method')
			? raw('method')
					.split(',')
					.map((m) => m.trim().toUpperCase())
					.filter(Boolean)
			: [],
		status: raw('status').toLowerCase(),
		ip: raw('ip'),
		q: raw('q'),
	};

	const given = Object.entries(f).filter(([, v]) => (Array.isArray(v) ? v.length : Boolean(v)));
	const unsupported = given.map(([k]) => k).filter((k) => !ds.filters.includes(k));
	if (unsupported.length) throw new FilterError(`Not a filter for this dataset: ${unsupported.join(', ')}`);

	if (f.from && f.to && f.from >= f.to) throw new FilterError('from must be before to');
	if (f.owner && !LOGIN.test(f.owner)) throw new FilterError('owner must be a GitHub login');
	if (f.owner && f.unowned) throw new FilterError('Use owner or unowned, not both');
	if (f.webhook && (f.webhook.length > 64 || !/^[a-z\d]+$/i.test(f.webhook))) throw new FilterError('webhook must be an endpoint or a numeric id');
	const badMethod = f.method.find((m) => !METHODS.has(m));
	if (badMethod) throw new FilterError(`Unknown method: ${badMethod}`);
	if (f.method.length > METHODS.size) throw new FilterError('Too many methods');
	if (f.status && !/^([1-5]xx|[1-5]\d\d)$/.test(f.status)) throw new FilterError('status must be a code like 404 or a class like 4xx');
	if (f.ip && !IP.test(f.ip)) throw new FilterError('ip must be an IPv4 or IPv6 address');
	if (f.q.length > 200) throw new FilterError('q is limited to 200 characters');
	return f;
};

// The filters that are set, for storing and logging.
export const activeFilters = (filters) => Object.fromEntries(Object.entries(filters).filter(([, v]) => (Array.isArray(v) ? v.length : Boolean(v))));
