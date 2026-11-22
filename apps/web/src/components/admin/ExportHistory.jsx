import { useCallback, useEffect, useState } from 'react';
import { Download, FileDown, Loader2, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { deleteExport, formatBytes, listAdminExports, saveExport } from '../../lib/exports';
import { formatRelative } from '../../utils/formatRelative';
import { formatUserDate } from '../../utils/formatUserDate';
import { cn } from '../../lib/utils';
import { Button } from '../ui/Button';
import { Pagination } from '../ui/Pagination';
import { Skeleton } from '../ui/Skeleton';

const PER_PAGE = 10;
const number = new Intl.NumberFormat();

const DATASET_LABELS = { requests: 'Requests', webhooks: 'Webhooks', users: 'Users', api_keys: 'API keys', stats: 'Daily stats' };

const STATUS_STYLES = {
  running: 'border-info/30 bg-info/10 text-info',
  done: 'border-success/30 bg-success/10 text-success',
  failed: 'border-destructive/30 bg-destructive/10 text-destructive',
  expired: 'text-muted-foreground',
  deleted: 'text-muted-foreground',
};

const Time = ({ value }) =>
  value ? (
    <time dateTime={value} title={formatUserDate(value)}>
      {formatRelative(value)}
    </time>
  ) : null;

// "owner=bob · method=POST,PUT" from the stored filters; the webhook id of an owner's export is shown separately.
const describeFilters = (exp) => {
  const entries = Object.entries(exp.filters ?? {}).filter(([key]) => !(exp.scope === 'webhook' && key === 'webhook'));
  if (entries.length === 0) return exp.scope === 'webhook' ? 'All stored requests' : 'Everything';
  return entries.map(([key, value]) => `${key}=${value === true ? 'yes' : value}`).join(' · ');
};

// Every export on the platform, admin and webhook owners', newest first: the audit trail of who exported what.
export function ExportHistory({ refreshKey }) {
  const [page, setPage] = useState(0);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [deleting, setDeleting] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await listAdminExports({ limit: PER_PAGE, offset: page * PER_PAGE }));
      setError(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [page]);

  useEffect(() => {
    load();
  }, [load, refreshKey]);

  // Exports still building (here or by the cron) are re-checked until they settle.
  const running = data?.data?.some((e) => e.status === 'running');
  useEffect(() => {
    if (!running) return undefined;
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [running, load]);

  const handleDelete = async (exp) => {
    setDeleting(exp.id);
    try {
      await deleteExport(exp.id);
      toast.success('Export file deleted');
      load();
    } catch (err) {
      toast.error(err.message || 'Failed to delete export');
    } finally {
      setDeleting(null);
    }
  };

  const rows = data?.data ?? [];

  return (
    <section className="space-y-4">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-lg font-semibold tracking-tight">
          Export history {data && <span className="text-sm font-normal text-muted-foreground tabular-nums">({number.format(data.total)})</span>}
        </h2>
        <p className="text-xs text-muted-foreground">Files are kept 7 days, records 90</p>
      </div>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      <div className="overflow-x-auto rounded-xl border bg-card shadow-xs">
        <table className="w-full text-sm">
          <thead className="border-b bg-subtle text-left text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="px-4 py-2.5 font-medium">
                Export
              </th>
              <th scope="col" className="hidden px-4 py-2.5 font-medium md:table-cell">
                By
              </th>
              <th scope="col" className="px-4 py-2.5 text-right font-medium">
                Rows
              </th>
              <th scope="col" className="hidden px-4 py-2.5 text-right font-medium sm:table-cell">
                Size
              </th>
              <th scope="col" className="hidden px-4 py-2.5 font-medium lg:table-cell">
                Created
              </th>
              <th scope="col" className="px-4 py-2.5 text-right font-medium">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {loading && !data ? (
              Array.from({ length: 2 }, (_, i) => (
                <tr key={i}>
                  <td colSpan={6} className="px-4 py-3">
                    <Skeleton className="h-8 w-full" />
                  </td>
                </tr>
              ))
            ) : rows.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-12 text-center text-sm text-muted-foreground">
                  <FileDown className="mx-auto mb-2 size-5" />
                  No exports yet.
                </td>
              </tr>
            ) : (
              rows.map((e) => {
                const available = e.status === 'done';
                return (
                  <tr key={e.id} className={cn('transition-opacity', loading && 'opacity-60')}>
                    <td className="max-w-0 px-4 py-3">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="truncate font-medium">
                          {e.scope === 'webhook' ? `${e.webhook?.name ?? 'Webhook'} requests` : DATASET_LABELS[e.dataset] || e.dataset}
                        </span>
                        <span className="shrink-0 rounded border px-1 font-mono text-[10px] text-muted-foreground uppercase">{e.format}</span>
                        <span className={cn('shrink-0 rounded border px-1.5 text-[10px] font-medium capitalize', STATUS_STYLES[e.status])}>{e.status}</span>
                        {e.truncated && <span className="shrink-0 text-[10px] text-muted-foreground">row limit</span>}
                      </div>
                      <p className="mt-0.5 truncate text-xs text-muted-foreground" title={e.error || describeFilters(e)}>
                        {e.status === 'failed' && e.error ? e.error : describeFilters(e)}
                      </p>
                    </td>
                    <td className="hidden px-4 py-3 whitespace-nowrap md:table-cell">
                      {e.requested_by ?? '—'}
                      <p className="text-xs text-muted-foreground">{e.scope === 'admin' ? 'Admin' : 'Owner'}</p>
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums">
                      {number.format(e.rows)}
                      {e.downloads > 0 && <p className="text-xs text-muted-foreground">{e.downloads}× downloaded</p>}
                    </td>
                    <td className="hidden px-4 py-3 text-right whitespace-nowrap tabular-nums sm:table-cell">{formatBytes(e.bytes)}</td>
                    <td className="hidden px-4 py-3 whitespace-nowrap text-muted-foreground lg:table-cell">
                      <Time value={e.created_at} />
                      {available && (
                        <p className="text-xs">
                          expires <Time value={e.expires_at} />
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex justify-end gap-1">
                        {e.status === 'running' && <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="Building" />}
                        {available && (
                          <Button variant="ghost" size="icon-sm" onClick={() => saveExport(e)} aria-label={`Download ${e.filename}`} title="Download">
                            <Download />
                          </Button>
                        )}
                        {(available || e.status === 'running' || e.status === 'failed') && (
                          <Button variant="ghost" size="icon-sm" onClick={() => handleDelete(e)} disabled={deleting === e.id} aria-label="Delete export file" title="Delete file">
                            {deleting === e.id ? <Loader2 className="animate-spin" /> : <Trash2 />}
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <Pagination page={page} totalPages={data?.totalPages ?? 0} onChange={setPage} />
    </section>
  );
}
