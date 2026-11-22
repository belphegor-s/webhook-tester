// Admin data export. Each dataset lists the filters the API accepts for it (POST /api/admin/exports).
export const EXPORT_DATASETS = [
  { id: 'requests', label: 'Requests', filters: ['range', 'owner', 'unowned', 'webhook', 'method', 'status', 'ip', 'q'], search: 'Body, query string or user agent' },
  { id: 'webhooks', label: 'Webhooks', filters: ['range', 'owner', 'unowned', 'webhook', 'q'], search: 'Name, endpoint or description' },
  { id: 'users', label: 'Users', filters: ['range', 'owner', 'q'], search: 'Login, name or email' },
  { id: 'api_keys', label: 'API keys', filters: ['range', 'owner', 'q'], search: 'Key name or prefix' },
  { id: 'stats', label: 'Daily stats', filters: ['range', 'owner', 'unowned', 'webhook'] },
];

export const EXPORT_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
export const DEFAULT_MAX_ROWS = 100_000;
export const MAX_ROWS_LIMIT = 1_000_000;

// The filters that apply to `dataset`, as the POST /api/admin/exports body expects them. Empty values are left out.
export function exportFilters(dataset, filters) {
  const allowed = new Set(EXPORT_DATASETS.find((d) => d.id === dataset)?.filters ?? []);
  const params = {};
  const set = (key, value) => {
    if (value) params[key] = value;
  };
  if (allowed.has('range')) {
    set('from', filters.from);
    set('to', filters.to);
  }
  if (allowed.has('unowned') && filters.unowned) params.unowned = true;
  else if (allowed.has('owner')) set('owner', filters.owner.trim());
  if (allowed.has('webhook')) set('webhook', filters.webhook.trim());
  if (allowed.has('method') && filters.methods.length) params.method = filters.methods.join(',');
  if (allowed.has('status')) set('status', filters.status.trim());
  if (allowed.has('ip')) set('ip', filters.ip.trim());
  if (allowed.has('q')) set('q', filters.q.trim());
  return params;
}

