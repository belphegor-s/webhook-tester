import { useEffect, useRef, useState } from 'react';
import { Download, Loader2, X } from 'lucide-react';
import { toast } from 'sonner';
import { DEFAULT_MAX_ROWS, EXPORT_DATASETS, EXPORT_METHODS, MAX_ROWS_LIMIT, exportFilters } from '../../lib/adminExport';
import { formatBytes, saveExport, startAdminExport, waitForExport } from '../../lib/exports';
import { fieldClasses } from '../../lib/styles';
import { cn } from '../../lib/utils';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { Switch } from '../ui/Switch';

const number = new Intl.NumberFormat();

const EMPTY_FILTERS = { from: '', to: '', owner: '', unowned: false, webhook: '', methods: [], status: '', ip: '', q: '' };

const STATUS_OPTIONS = [
  ['', 'Any status'],
  ['2xx', '2xx success'],
  ['3xx', '3xx redirect'],
  ['4xx', '4xx client error'],
  ['5xx', '5xx server error'],
];

const Field = ({ label, htmlFor, hint, className, children }) => (
  <div className={cn('flex min-w-0 flex-col gap-1.5', className)}>
    <label htmlFor={htmlFor} className="text-xs font-medium text-muted-foreground">
      {label}
    </label>
    {children}
    {hint && <p className="text-[11px] text-muted-foreground/80">{hint}</p>}
  </div>
);

// Options get explicit popover colors: some browsers ignore color-scheme for the open list.
const Select = ({ className, ...props }) => (
  <select className={cn(fieldClasses, 'h-9 py-1 pr-8 [&_option]:bg-popover [&_option]:text-popover-foreground', className)} {...props} />
);

const describe = (exp) => `${number.format(exp.rows)} rows · ${formatBytes(exp.bytes)} · ${number.format(exp.rows_read)} D1 rows read`;

// Filtered dump of any dataset as CSV or NDJSON. The API builds the file in R2; this drives it and downloads it.
export function ExportPanel({ onExported }) {
  const [dataset, setDataset] = useState('requests');
  const [format, setFormat] = useState('csv');
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [maxRows, setMaxRows] = useState(String(DEFAULT_MAX_ROWS));
  const [progress, setProgress] = useState(null);
  const [last, setLast] = useState(null);
  const abortRef = useRef(null);

  // Leaving the admin view stops watching; the server's cron finishes the export in the background.
  useEffect(() => () => abortRef.current?.abort(), []);

  const spec = EXPORT_DATASETS.find((d) => d.id === dataset);
  const has = (name) => spec.filters.includes(name);
  const update = (patch) => setFilters((f) => ({ ...f, ...patch }));
  const toggleMethod = (m) => update({ methods: filters.methods.includes(m) ? filters.methods.filter((x) => x !== m) : [...filters.methods, m] });
  const running = progress !== null;
  // Only filters this dataset accepts count; the rest are kept for when the admin switches back.
  const active = Object.keys(exportFilters(dataset, filters)).length > 0;

  const parsedMax = Number(maxRows);
  const maxValid = Number.isInteger(parsedMax) && parsedMax >= 1 && parsedMax <= MAX_ROWS_LIMIT;
  const rangeInvalid = Boolean(filters.from && filters.to && filters.from > filters.to);

  const handleExport = async (e) => {
    e.preventDefault();
    if (!maxValid || rangeInvalid) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setProgress({ rows: 0, bytes: 0, rows_read: 0 });
    try {
      const started = await startAdminExport({ dataset, format, max_rows: parsedMax, ...exportFilters(dataset, filters) });
      onExported?.();
      const done = await waitForExport(started, { signal: controller.signal, onProgress: setProgress });
      setLast({ ...done, label: spec.label });
      saveExport(done);
      if (done.truncated) toast.warning(`Stopped at ${number.format(done.rows)} rows. Raise the row limit or narrow the filters for the rest.`);
      else toast.success(`Exported ${number.format(done.rows)} ${spec.label.toLowerCase()}`);
    } catch (err) {
      if (err.name === 'AbortError') toast('Stopped watching. The export keeps building on the server; download it from the history below.');
      else toast.error(err.message || 'Export failed');
    } finally {
      abortRef.current = null;
      setProgress(null);
      onExported?.();
    }
  };

  return (
    <section aria-label="Export data" className="rounded-xl border bg-card p-4 shadow-xs sm:p-5">
      <div className="min-w-0">
        <h2 className="text-sm font-medium">Export data</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Download any dataset across every account. Leave the filters empty to export everything. Files are built on the server and kept for 7 days. Credential headers stay redacted,
          webhook secrets and key hashes are never included, and every export is recorded below.
        </p>
      </div>

      <form onSubmit={handleExport} className="mt-5 space-y-4">
        <fieldset disabled={running} className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Dataset" htmlFor="export-dataset">
            <Select id="export-dataset" value={dataset} onChange={(e) => setDataset(e.target.value)}>
              {EXPORT_DATASETS.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Format" htmlFor="export-format">
            <Select id="export-format" value={format} onChange={(e) => setFormat(e.target.value)}>
              <option value="csv">CSV (spreadsheets)</option>
              <option value="ndjson">NDJSON (one JSON object per line)</option>
            </Select>
          </Field>
          <Field label="From (UTC)" htmlFor="export-from">
            <Input id="export-from" type="date" value={filters.from} max={filters.to || undefined} onChange={(e) => update({ from: e.target.value })} />
          </Field>
          <Field label="To (UTC, inclusive)" htmlFor="export-to">
            <Input id="export-to" type="date" value={filters.to} min={filters.from || undefined} onChange={(e) => update({ to: e.target.value })} aria-invalid={rangeInvalid || undefined} />
          </Field>

          {has('owner') && (
            <Field label={dataset === 'users' ? 'Login' : 'Owner login'} htmlFor="export-owner">
              <Input
                id="export-owner"
                value={filters.unowned && has('unowned') ? '' : filters.owner}
                onChange={(e) => update({ owner: e.target.value })}
                placeholder="octocat"
                disabled={filters.unowned && has('unowned')}
                autoComplete="off"
                spellCheck={false}
              />
            </Field>
          )}
          {has('webhook') && (
            <Field label="Webhook" htmlFor="export-webhook">
              <Input id="export-webhook" value={filters.webhook} onChange={(e) => update({ webhook: e.target.value })} placeholder="Endpoint or ID" autoComplete="off" spellCheck={false} />
            </Field>
          )}
          {has('status') && (
            <Field label="Status" htmlFor="export-status">
              <Select id="export-status" value={filters.status} onChange={(e) => update({ status: e.target.value })}>
                {STATUS_OPTIONS.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          {has('ip') && (
            <Field label="Sender IP" htmlFor="export-ip">
              <Input id="export-ip" value={filters.ip} onChange={(e) => update({ ip: e.target.value })} placeholder="203.0.113.7" autoComplete="off" spellCheck={false} />
            </Field>
          )}
          {has('q') && (
            <Field label="Contains text" htmlFor="export-q" hint={spec.search} className="sm:col-span-2">
              <Input id="export-q" type="search" value={filters.q} onChange={(e) => update({ q: e.target.value })} maxLength={200} />
            </Field>
          )}
          {has('method') && (
            <Field label="Methods" className="sm:col-span-2" hint={filters.methods.length ? null : 'Any method'}>
              <div role="group" aria-label="Methods" className="flex flex-wrap gap-1.5">
                {EXPORT_METHODS.map((m) => {
                  const on = filters.methods.includes(m);
                  return (
                    <button
                      key={m}
                      type="button"
                      aria-pressed={on}
                      onClick={() => toggleMethod(m)}
                      className={cn(
                        'h-7 rounded-md border px-2.5 font-mono text-[11px] font-medium transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50',
                        on ? 'border-foreground bg-foreground text-background' : 'bg-background text-muted-foreground hover:text-foreground dark:bg-input/20',
                      )}
                    >
                      {m}
                    </button>
                  );
                })}
              </div>
            </Field>
          )}
          {has('unowned') && (
            <div className="flex items-center gap-2.5 self-end pb-2">
              <Switch id="export-unowned" checked={filters.unowned} onCheckedChange={(v) => update({ unowned: v })} aria-label="Only webhooks without an owner" />
              <label htmlFor="export-unowned" className="text-sm">
                Only webhooks without an owner
              </label>
            </div>
          )}
          <Field label="Row limit" htmlFor="export-max" hint={`Up to ${number.format(MAX_ROWS_LIMIT)}`}>
            <Input
              id="export-max"
              type="number"
              inputMode="numeric"
              min={1}
              max={MAX_ROWS_LIMIT}
              step={1}
              value={maxRows}
              onChange={(e) => setMaxRows(e.target.value)}
              aria-invalid={!maxValid || undefined}
            />
          </Field>
        </fieldset>

        {rangeInvalid && (
          <p role="alert" className="text-xs text-destructive">
            The start date is after the end date.
          </p>
        )}

        <div className="flex flex-col gap-3 border-t pt-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="min-h-4 text-xs text-muted-foreground tabular-nums" role="status" aria-live="polite">
            {running
              ? `Exporting… ${describe(progress)}`
              : last && `Last export: ${last.label}, ${describe(last)}${last.truncated ? ' (stopped at the row limit)' : ''}.`}
          </p>
          <div className="flex shrink-0 gap-2 self-start sm:self-auto">
            {running ? (
              <Button variant="outline" size="sm" onClick={() => abortRef.current?.abort()}>
                <X />
                Stop watching
              </Button>
            ) : (
              active && (
                <Button variant="ghost" size="sm" onClick={() => setFilters(EMPTY_FILTERS)}>
                  Clear filters
                </Button>
              )
            )}
            <Button type="submit" size="sm" disabled={running || !maxValid || rangeInvalid}>
              {running ? <Loader2 className="animate-spin" /> : <Download />}
              {active ? 'Export filtered' : 'Export all'}
            </Button>
          </div>
        </div>
      </form>
    </section>
  );
}
