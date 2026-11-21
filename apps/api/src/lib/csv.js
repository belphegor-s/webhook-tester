// RFC 4180 CSV: every field quoted, quotes doubled, CRLF line endings.

// Spreadsheet apps run cells starting with these as formulas. Captured bodies and headers come from whoever
// calls the public endpoint, so such cells get a leading apostrophe (OWASP "CSV injection" guidance).
const FORMULA_START = /^[=+\-@\t\r]/;

const field = (value) => {
	if (value === null || value === undefined) return '';
	if (typeof value === 'number') return String(value);
	let text = String(value);
	if (FORMULA_START.test(text)) text = `'${text}`;
	return `"${text.replace(/"/g, '""')}"`;
};

export const csvRow = (values) => `${values.map(field).join(',')}\r\n`;

// UTF-8 byte order mark, so Excel opens the file as UTF-8 instead of the system code page.
export const CSV_BOM = '﻿';
