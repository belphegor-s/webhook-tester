import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, Hourglass, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { formatBytes, listWebhookExports, saveExport, startWebhookExport, waitForExport } from '../../lib/exports';
import { retentionLabel } from '../../lib/config';
import { formatRelative } from '../../utils/formatRelative';
import { formatUserDate } from '../../utils/formatUserDate';
import { Button } from '../ui/Button';

const number = new Intl.NumberFormat();
const RECENT = 3;

// Retention notice above a webhook's requests, with the CSV export. The file is built on the server, downloaded
// when ready, and stays available for a few days (listed under the notice).
export function RetentionCard({ webhook, retentionDays }) {
  const [running, setRunning] = useState(false);
  const [recent, setRecent] = useState([]);
  const abortRef = useRef(null);

  const loadRecent = useCallback(async () => {
    try {
      const list = await listWebhookExports(webhook.endpoint);
      setRecent(list.filter((e) => e.status === 'done').slice(0, RECENT));
    } catch {
      setRecent([]);
    }
  }, [webhook.endpoint]);

  useEffect(() => {
    loadRecent();
    return () => abortRef.current?.abort();
  }, [loadRecent]);

  const handleExport = async () => {
    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    const id = toast.loading('Preparing CSV…');
    try {
      const started = await startWebhookExport(webhook.endpoint, { format: 'csv' });
      const done = await waitForExport(started, {
        signal: controller.signal,
        onProgress: (e) => e.status === 'running' && toast.loading(`Preparing CSV… ${number.format(e.rows)} requests`, { id }),
      });
      saveExport(done);
      const message = done.rows ? `Downloaded ${number.format(done.rows)} request${done.rows === 1 ? '' : 's'}` : 'Downloaded an empty CSV: no requests stored yet';
      if (done.truncated) toast.warning(`Downloaded the newest ${number.format(done.rows)} requests (export limit)`, { id });
      else toast.success(message, { id });
      loadRecent();
    } catch (err) {
      if (err.name === 'AbortError') toast.dismiss(id);
      else toast.error(err.message || 'Export failed', { id });
    } finally {
      abortRef.current = null;
      setRunning(false);
    }
  };

  return (
    <div className="rounded-xl border bg-card px-4 py-3 shadow-xs">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full border bg-muted">
            <Hourglass className="size-3.5 text-muted-foreground" />
          </span>
          <div className="text-sm">
            <p className="font-medium">Requests are kept for {retentionLabel(retentionDays)}</p>
            <p className="mt-0.5 text-muted-foreground">Older requests are deleted automatically within minutes and can&apos;t be recovered. Download a CSV to keep a copy.</p>
          </div>
        </div>
        <Button variant="outline" size="sm" onClick={handleExport} disabled={running} className="self-start sm:self-auto">
          {running ? <Loader2 className="animate-spin" /> : <Download />}
          Download CSV
        </Button>
      </div>
      {recent.length > 0 && (
        <div className="mt-3 border-t pt-2.5 sm:pl-10">
          <p className="text-xs text-muted-foreground">Recent exports, downloadable for 7 days:</p>
          <ul className="mt-1 space-y-0.5">
            {recent.map((e) => (
              <li key={e.id} className="flex min-w-0 items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => saveExport(e)}
                  className="truncate font-medium text-foreground underline decoration-border underline-offset-4 transition-colors hover:decoration-foreground"
                  title={e.filename}
                >
                  {e.filename}
                </button>
                <span className="shrink-0 text-muted-foreground tabular-nums">
                  {number.format(e.rows)} rows · {formatBytes(e.bytes)} ·{' '}
                  <time dateTime={e.created_at} title={formatUserDate(e.created_at)}>
                    {formatRelative(e.created_at)}
                  </time>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
