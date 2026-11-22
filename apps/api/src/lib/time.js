// SQLite CURRENT_TIMESTAMP ("YYYY-MM-DD HH:MM:SS", UTC) to ISO 8601 with an explicit zone. Other values pass through.
export const isoUtc = (value) => (typeof value === 'string' && value.length === 19 && value[10] === ' ' ? `${value.replace(' ', 'T')}Z` : value);

// A Date to the stored timestamp format, so range filters compare as plain text against created_at columns.
export const sqliteUtc = (date) => date.toISOString().slice(0, 19).replace('T', ' ');
