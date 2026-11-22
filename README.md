# Webhook Tester

Create webhook endpoints, then capture and inspect every request they receive.

| Path       | What                                   | Deployed to                               |
| ---------- | -------------------------------------- | ----------------------------------------- |
| `apps/api` | Hono API + ingest on Cloudflare Workers, D1 storage | Cloudflare Worker `webhook-tester` at `hooks.procd.cc` |
| `apps/web` | React + Vite landing page and dashboard | Vercel at `webhooks.procd.cc`             |

Each app keeps its own `package.json` and lockfile, so both deploy exactly as before.

## Web routes

| Path | What |
| --- | --- |
| `/` | Public landing page. The hero background (`src/components/landing/SignalField.jsx`) is a WebGL2 halftone field whose simulated requests feed the live preview below it. |
| `/app` | Dashboard (sign-in screen when signed out). Old dashboard links on `/` carrying `webhook_endpoint`, `view`, `page`, `req_page` or `auth_error` are moved here. |
| `/docs`, `/terms`, `/privacy` | Public API reference and legal pages. |

`vite build` also writes `docs.html`, `terms.html`, `privacy.html` and `app.html` (served through Vercel `cleanUrls`) so each route has its own title, description, canonical URL and Open Graph tags, plus `robots.txt` and, when the site origin is known (`VITE_SITE_URL` or Vercel's production URL), `sitemap.xml`. `/app` is `noindex`. The social card is `public/images/og-image.png` (1200×630).

## How auth works

- Users sign in with **GitHub OAuth**. Only accounts with a **verified email address** get in (primary verified email preferred, else any verified one).
- The dashboard proxies `/api/*` to the worker (`apps/web/vercel.json` rewrite in production, Vite `server.proxy` in development). The worker's session cookie (`wt_session`, HttpOnly, `SameSite=Lax`, `Secure` on https) is therefore first-party to the dashboard. Cookie-authenticated writes must also pass an Origin check against `APP_URL`.
- Sessions last 30 days and are stored as SHA-256 hashes in D1. Logging out deletes the session row.
- Each account owns its webhooks, their requests and stats, and its **API keys**. Other accounts get `404` for anything they don't own.
- API keys (`whk_…`) are created in the dashboard (account menu → API keys). The full key is shown once; only its hash is stored. Send it as `x-api-key: whk_…` or `Authorization: Bearer whk_…`. Keys can use every `/api/webhooks…` route, but can't list, create or revoke keys.
- `POST/PUT/… /webhook/:endpoint` (ingest) and `/health` stay public.

### Admin

Accounts whose verified GitHub email is listed in `ADMIN_EMAILS` (comma-separated var in `apps/api/wrangler.jsonc`, case-insensitive) get an **Admin** item in the account menu (`/?view=admin`): platform totals, requests per day for the last 14 days, and a searchable user list with each account's webhooks, requests, API keys and activity, the on-demand retention cleanup, and a data export.

#### Data exports

Exports are built on the server into R2 (`EXPORTS` bucket, `webhook-tester-exports`) and recorded in `data_exports` (migration `0005`): who asked, scope, dataset, filters, status, rows, bytes, D1 rows read, downloads. Files are downloadable for 7 days; records stay 90 days as the audit trail.

- **Owners**: **Download CSV** above a webhook's requests (`POST /api/webhooks/:endpoint/exports`, session or API key) exports that webhook's stored requests, up to 100,000 rows, and lists the recent files under the notice.
- **Admins**: **Admin → Export data** (`POST /api/admin/exports`, admin session) dumps any dataset across every account, up to 1,000,000 rows. **Export history** lists every export on the platform (`GET /api/admin/exports`).

| Dataset | Filters |
| --- | --- |
| `requests` | `from`, `to`, `owner`, `unowned`, `webhook`, `method`, `status`, `ip`, `q` (body, query string, user agent) |
| `webhooks` | `from`, `to`, `owner`, `unowned`, `webhook`, `q` (name, endpoint, description) |
| `users` | `from`, `to`, `owner` (login), `q` (login, name, email) |
| `api_keys` | `from`, `to`, `owner`, `q` (name, prefix) |
| `stats` | `from`, `to` (by day), `owner`, `unowned`, `webhook` |

`from`/`to` are UTC dates (`YYYY-MM-DD`, `to` inclusive) or ISO timestamps (`to` exclusive). `owner` is a GitHub login, `webhook` an endpoint or numeric id, `method` a comma list, `status` a code (`404`) or class (`4xx`). Owners can use `from`, `to`, `method`, `status`, `ip` and `q`.

How a file is built (`src/jobs/exports.js`):

- A file is a series of R2 objects `data-exports/<id>/<n>`, one per **slice**. A slice takes the export's lease, reads up to 2 keyset pages of 250 rows (`(created_at, id) < cursor`, newest first), writes one object and saves the cursor. Small exports finish in the slices run by the creating request. Larger ones continue on `POST /api/exports/:id/run` (the dashboard polls it), and the 5-minute cron resumes any running export nobody is polling. No single invocation runs long: Workers Free allows ~10 ms CPU, and formatting 1,000 rows takes ~8 ms.
- A failed slice is retried. Three in a row mark the export `failed`. A lapsed lease (60 s) lets another caller take over.
- `GET /api/exports/:id/download` streams the parts in order with an exact `Content-Length`. The dashboard hands that URL to the browser's download manager, so nothing is buffered in memory. Rows that arrive while an export is built are not included (keyset snapshot).
- Pages stop at ~4M characters, and bodies, headers and query strings over 32 KB are fetched per row, so large captured bodies (D1 rows go up to 2 MB) can't exhaust Worker memory. Requests are read without joins. Webhook and owner details are looked up once per page, so an export reads about one D1 row per exported row plus the rows its filters skip.
- Never exported: webhook secrets (only `has_secret`), API key hashes, sessions. Credential headers are redacted as in the dashboard, and `q` never searches headers, so it can't probe redacted values. Admin-scope exports are visible to admins only. Downloads refuse cross-site requests.
- Cleanup: the cron deletes files past `expires_at` (status `expired`). `DELETE /api/exports/:id` removes one early (`deleted`), and deleting a webhook deletes its export files. As a backstop for anything missed (e.g. a deleted account), add a lifecycle rule: `npx wrangler r2 bucket lifecycle add webhook-tester-exports expire-exports data-exports/ --expire-days 8`.
- Logs: `export_created`, `export_done`, `export_failed`, `export_download` (Workers Logs, with who and which filters).

`GET /api/webhooks/:endpoint/requests/export.csv` still streams up to 10,000 rows in one response for scripts. It does all the work in one invocation, so prefer exports for anything large.

`/api/admin/*` requires a dashboard session from an admin account; API keys never grant admin, and everyone else gets `404`.

### Realtime

`GET /api/stream` is a Server-Sent Events stream for the caller's account (session or API key). Each account has one `RealtimeHub` Durable Object holding its open streams. Ingest and the webhook routes publish into it after each write.

| Event | Data |
| --- | --- |
| `ready` | stream is live (sent first) |
| `ping` | heartbeat, every 20s |
| `request` | `{ webhook_id, endpoint, request_id }` |
| `webhook.created`, `webhook.updated`, `webhook.deleted` | `{ webhook_id, endpoint }` |

Events are notifications only; clients refetch through the REST API, so nothing large or sensitive goes over the stream. An account keeps up to 20 open streams, and when a 21st opens, the oldest is closed. Streams are also recycled every 10 minutes. `EventSource` reconnects automatically, and the dashboard resyncs after a reconnect. The dashboard falls back to 5s polling whenever the stream isn't confirmed live.

```sh
curl -N https://hooks.procd.cc/api/stream -H "x-api-key: whk_..."
```

### API

| Method | Path | Auth |
| --- | --- | --- |
| GET | `/api/auth/github/login?next=/path` | public, starts OAuth |
| GET | `/api/auth/github/callback` | public, OAuth redirect URI |
| GET | `/api/auth/me` | session or key |
| POST | `/api/auth/logout` | session |
| GET, POST | `/api/keys` | session |
| DELETE | `/api/keys/:id` | session |
| GET, POST | `/api/webhooks` | session or key |
| GET | `/api/webhooks/:endpoint` | session or key |
| PATCH, PUT, DELETE | `/api/webhooks/:id` | session or key |
| GET | `/api/webhooks/:endpoint/requests` | session or key |
| GET | `/api/webhooks/:endpoint/requests/export.csv` | session or key (CSV download) |
| GET | `/api/webhooks/:id/stats` | session or key |
| GET | `/api/stream` | session or key (SSE) |
| GET | `/api/admin/overview`, `/api/admin/users?q=` | admin session |
| POST | `/api/admin/cleanup` | admin session, runs retention cleanup now |
| POST, GET | `/api/admin/exports` | admin session, start a dump / export history (see Data exports) |
| POST, GET | `/api/webhooks/:endpoint/exports` | session or key, start / list a webhook's exports |
| GET, DELETE | `/api/exports/:id` | owner (or admin), export status / delete the file |
| POST | `/api/exports/:id/run` | owner (or admin), build the next slice |
| GET | `/api/exports/:id/download` | owner (or admin), the file |
| ANY | `/webhook/:endpoint` | public (webhook secret if set) |

### Data retention

D1 bills rows read and written, so captured requests don't live forever.

- A cron trigger (`*/5 * * * *`, `apps/api/wrangler.jsonc`) runs `src/jobs/cleanup.js` every 5 minutes. It deletes, in batches of 5,000:
  - requests older than `REQUEST_RETENTION_DAYS` (var, default **7**),
  - `webhook_stats` rows older than 90 days,
  - expired sessions.
  A run's counts are logged as `cleanup {...}`. Any backlog beyond 200k rows per table is finished by the next runs. Runs with nothing to delete only touch the indexes, so the frequency costs almost nothing.
- Admins can run it on demand: **Admin → Run cleanup now**, or `POST /api/admin/cleanup` (admin session). The response has the deleted counts per table.
- Users see the window in the dashboard (banner above each request list, an "Auto-deletes" time on every request, the new-webhook dialog), on the landing FAQ, the privacy policy and the API docs. Change the var **and** `REQUEST_RETENTION_DAYS` in `apps/web/src/lib/config.js` together; the dashboard banner reads the live value from the API (`retention_days`).
- **Download CSV** builds an export of the webhook's stored requests in R2 (see Data exports): UTF-8 with BOM, RFC 4180 quoting, credential headers redacted, formula-like cells prefixed with `'`.
- Migration `0004` adds `webhooks.request_count` / `last_request_at`, kept current by ingest (+1, in the same batch as the insert) and the cleanup (−n via `DELETE … RETURNING`). The webhook list, request list totals and admin views read these instead of counting `webhook_requests`: the old webhook-list query read every stored request twice (82k rows per load at 41k requests) and alone exhausted D1's 5M/day free reads. **Deploy order: `db:migrate:remote` first, then `deploy:api`** (ingest writes the new columns).
- Migration `0003` adds a `(webhook_id, created_at)` index, so listing a page (and the dashboard's 5s poll) reads one page of rows instead of scanning and sorting every request of the webhook.

Test the cron locally: `npx wrangler dev --test-scheduled`, then `curl "http://localhost:8787/__scheduled?cron=*/5+*+*+*+*"`.

## Local development

```sh
npm run install:all

# 1. GitHub OAuth app for dev: https://github.com/settings/developers → New OAuth App
#    Homepage URL:  http://localhost:5173
#    Callback URL:  http://localhost:5173/api/auth/github/callback
cp apps/api/.dev.vars.example apps/api/.dev.vars   # fill GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET
cp apps/web/.env.example apps/web/.env             # optional

npm run db:migrate:local
npm run dev:api    # worker on :8787
npm run dev:web    # dashboard on :5173, proxies /api to :8787
```

## Production rollout (first deploy of accounts)

Run these in order. Deploy the worker and the dashboard back to back: the old dashboard's password login stops working as soon as the new worker is live.

1. **GitHub OAuth app (production)**, Homepage `https://webhooks.procd.cc`, Callback `https://webhooks.procd.cc/api/auth/github/callback`.
2. **Worker secrets**
   ```sh
   cd apps/api
   npx wrangler secret put GITHUB_CLIENT_ID
   npx wrangler secret put GITHUB_CLIENT_SECRET
   ```
   `APP_URL` is a plain var in `wrangler.jsonc`.
3. **Migrate D1**: `npm run db:migrate:remote`. `0001_initial.sql` uses `IF NOT EXISTS`, so it is a no-op on the existing database; `0002` adds `users`, `sessions`, `api_keys` and `webhooks.user_id`.
4. **Deploy the worker**: `npm run deploy:api`.
5. **Vercel**: point the project at this repository with **Root Directory `apps/web`** (framework preset Vite). Remove the old env vars `APP_PASSWORD`, `TOKEN_SECRET` and `API_KEY`; keep `VITE_WEBHOOK_BASE_URL`. Deploy.
6. **Claim the webhooks created before accounts existed.** They keep receiving deliveries but are hidden until assigned. Sign in once, then:
   ```sh
   cd apps/api
   npx wrangler d1 execute webhook-db --remote --command \
     "UPDATE webhooks SET user_id = (SELECT id FROM users WHERE login = '<your-github-login>') WHERE user_id IS NULL"
   ```
7. Optional cleanup: `npx wrangler secret delete API_KEY` (the global key is no longer read).
