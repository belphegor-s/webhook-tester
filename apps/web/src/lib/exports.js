import { authFetch } from './auth';

// Server-side exports: the API builds the file in R2 a slice at a time and keeps it for a few days.
// Flow: start (POST) → drive with waitForExport (POST /run until done) → saveExport (browser download).

const send = async (url, { method = 'GET', body, signal } = {}) => {
  const res = await authFetch(url, {
    method,
    signal,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error || `Request failed (${res.status})`);
  return data;
};

export const startWebhookExport = (endpoint, { format = 'csv', ...filters } = {}) =>
  send(`/api/webhooks/${encodeURIComponent(endpoint)}/exports`, { method: 'POST', body: { format, ...filters } });

export const listWebhookExports = (endpoint) => send(`/api/webhooks/${encodeURIComponent(endpoint)}/exports`).then((d) => d?.data ?? []);

export const startAdminExport = (body) => send('/api/admin/exports', { method: 'POST', body });

export const listAdminExports = ({ limit, offset }) => send(`/api/admin/exports?limit=${limit}&offset=${offset}`);

export const deleteExport = (id) => send(`/api/exports/${encodeURIComponent(id)}`, { method: 'DELETE' });

const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new DOMException('Aborted', 'AbortError'));
    });
  });

// Asks the API for slices until the export is no longer running. When another run holds the slice (a second tab,
// or the cron resuming it), waits a moment and asks again. Stopping (abort) leaves the export to the server's cron,
// which finishes it in the background. Resolves with the final export; throws if it failed.
export async function waitForExport(exp, { signal, onProgress } = {}) {
  let current = exp;
  onProgress?.(current);
  while (current.status === 'running') {
    const next = await send(`/api/exports/${encodeURIComponent(current.id)}/run`, { method: 'POST', signal });
    current = next;
    onProgress?.(current);
    if (current.status === 'running' && !next.advanced) await sleep(1500, signal);
  }
  if (current.status === 'failed') throw new Error(current.error ? `Export failed: ${current.error}` : 'Export failed');
  return current;
}

// Hands the file to the browser's download manager (same-origin link with the session cookie), so it streams to
// disk instead of being held in memory.
export function saveExport(exp) {
  if (!exp?.download_url) return;
  const a = document.createElement('a');
  a.href = exp.download_url;
  a.download = exp.filename || '';
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

const units = ['B', 'KB', 'MB', 'GB'];
export const formatBytes = (bytes) => {
  let n = bytes ?? 0;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i += 1;
  }
  return `${i === 0 ? n : n.toFixed(n < 10 ? 1 : 0)} ${units[i]}`;
};
