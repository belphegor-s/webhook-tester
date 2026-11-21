import { authFetch } from './auth';

const filenameFrom = (res, fallback) => {
  const match = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '');
  return match?.[1] || fallback;
};

// Downloads every stored request of a webhook as CSV. Resolves with { exported, total, truncated }.
export async function downloadRequestsCsv(endpoint) {
  const res = await authFetch(`/api/webhooks/${encodeURIComponent(endpoint)}/requests/export.csv`);
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.error || 'Export failed');
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filenameFrom(res, `${endpoint}-requests.csv`);
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);

  return {
    exported: Number(res.headers.get('X-Export-Count') ?? 0),
    total: Number(res.headers.get('X-Total-Count') ?? 0),
    truncated: res.headers.get('X-Export-Truncated') === 'true',
  };
}
