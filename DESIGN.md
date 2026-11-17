# Toesig design

Toesig is a personal monitoring tool. The part built now is an uptime monitor. A Cloudflare Worker checks HTTP(S) monitors every minute, stores the results in D1 and sends Pushover push notifications. A Tauri desktop app shows and manages the monitors, laid out like Uptime Kuma (`uptime-kuma-ref.jpeg`). Later issues add features to the same Worker and app. The fuller design agreed on 14 October 2026 (SDK, error tracking, incidents) is under "Planned full design" at the end and is not built. Toesighouer, the part that runs on every production server, has its own design in `TOESIGHOUER.md`.

## Layout

```
toesig/
├── worker/                 # Cloudflare Worker, D1 migrations and their tests
│   ├── src/
│   ├── migrations/
│   ├── test/
│   ├── wrangler.jsonc
│   └── package.json
└── desktop/                # Tauri 2 + Svelte 5 app
    ├── src/
    ├── src-tauri/
    ├── features/           # Gherkin scenarios and step definitions
    ├── scripts/install-desktop.sh
    ├── wdio.conf.ts
    └── package.json
```

Each folder has its own `package.json`, `node_modules` and tests. Commands below run from inside the folder they name.

## Worker

- TypeScript, Wrangler 4, one Worker named `toesig` on its `*.workers.dev` URL, one D1 database bound as `DB`. There is no web framework. `src/index.ts` exports `fetch` and `scheduled`.
- One cron trigger, `* * * * *`. The same run checks monitors, deletes old results at 00:00 UTC and sends the weekly summary on Mondays at 06:00 UTC (08:00 SAST).
- The account is on the Workers free plan: 100,000 D1 rows written and 5 million read per day, 50 subrequests and 10 ms of CPU per cron run, and 5 cron triggers per account. The data model below is shaped by these numbers.
- Secrets, set with `wrangler secret put`: `ADMIN_API_TOKEN` (required), `PUSHOVER_TOKEN` (required, the application token from the Pushover dashboard) and `PUSHOVER_USER` (required, your Pushover user key). `PUSHOVER_API_URL` is a plain var in `wrangler.jsonc`. Local runs read the secrets from `worker/.dev.vars`, which git ignores.
- `GET /health` needs no token and returns `{"status":"ok","version":"<package.json version>"}`.
- Every other route needs `Authorization: Bearer <ADMIN_API_TOKEN>`, compared in constant time. A missing or wrong token gets `401 {"error":"unauthorized"}` and changes nothing.
- CORS answers only the origins `tauri://localhost` and `http://localhost` with any port. Other origins get no CORS headers. The desktop app calls the Worker from Rust, so it does not depend on CORS.

### Admin API

| Route | Does |
|---|---|
| `GET /monitors` | Lists every monitor with its list figures (below) and `limit: 20`. |
| `POST /monitors` | Creates a monitor from `name`, `url`, optional `interval_s` (default 60) and optional `tags`. Returns 201 and the monitor. |
| `GET /monitors/:id` | One monitor with its detail figures. |
| `PATCH /monitors/:id` | Changes any of `name`, `url`, `interval_s`, `tags`, `paused`. |
| `DELETE /monitors/:id` | Deletes the monitor and all its check rows. Returns 204. |

- Validation failures return `400 {"error":"invalid","field":"<name>","message":"<sentence to show>"}`. A name is 1 to 60 characters. A URL must parse and use `http:` or `https:`. `interval_s` is a whole number from 60 to 86,400. A tag is `{name, colour}` with a name of 1 to 24 characters and a colour from the accent ids (`blue`, `teal`, `green`, `yellow`, `orange`, `red`, `pink`, `purple`, `slate`).
- A 21st monitor returns `409 {"error":"limit","message":"Toesig is limited to 20 monitors."}`.
- An unknown id returns `404 {"error":"not_found"}`.
- Pausing stops checks. Resuming, or changing the URL, sets the status back to `pending` and clears the failure streak.
- List figures, per monitor: the monitor fields, `status`, `last_ms`, `last_checked_at`, `uptime_24h` and `beats`, the checks of the last 2 hours as `{t, ok, ms}`, oldest first.
- Detail figures add `avg_ms_24h`, `uptime_30d` and `beats_24h`, the checks of the last 24 hours as `{t, ok, ms, reason}`. The app draws the detail heartbeat bar and the response-time chart from `beats_24h`.
- Uptime is `up / checks` over the window, as a percentage. It is `null` when the window has no checks. Average response time counts only checks that got a response.

## Data

Two tables, in `worker/migrations/0001_init.sql`. Neither has a secondary index, because D1 counts every index entry it changes as another row written.

`monitors`: `id` (integer primary key), `name`, `url`, `interval_s`, `tags` (JSON text), `paused` (0 or 1), `status` (`pending`, `up` or `down`), `fail_streak`, `first_fail_at`, `last_checked_at`, `last_ms`, `last_error`, `created_at`. Times are Unix seconds.

`check_hours`: one row per monitor per clock hour, `WITHOUT ROWID` with the primary key `(monitor_id, hour)`, where `hour` is the Unix second the hour starts.
- `checks`, `up`, `timed` (checks that got a response) and `total_ms` (sum of their response times) are the hourly summary.
- `beats` is a JSON array of that hour's checks. Each check is `[second_in_hour, ok, ms]`, with a fourth element, the reason, when the check failed. `ms` is `null` when there was no response.

Each check is one `INSERT ... SELECT ... WHERE EXISTS ... ON CONFLICT (monitor_id, hour) DO UPDATE` (see "Checks" step 5 for the guard) that adds to the counters and appends to `beats` with `json_insert(beats, '$[#]', json(?))`, plus one `UPDATE monitors`. The cron sends all of a run's writes in one `DB.batch()`.

The free-plan budget, with 20 monitors at 60 seconds:
- Writes: 2 rows per check, 57,600 a day, plus up to 480 a day for deleting old hours. The limit is 100,000.
- Reads per dashboard refresh: 20 monitor rows, then 25 hour rows per monitor for `uptime_24h` and 2 for `beats`, then 721 for the selected monitor's `uptime_30d` and 25 for its `beats_24h`. That is about 1,330 rows. A refresh every 30 seconds all day comes to about 3.8 million. The cron reads 20 rows a minute. The limit is 5 million.
- Summary queries select only the counter columns, so `beats` JSON is read only where it is shown.

Rows in `check_hours` older than 30 days are deleted in the 00:00 UTC run.

## Checks

Each cron run:

1. Reads the monitors that are not paused and are due: `last_checked_at` is null, or `last_checked_at + interval_s <= now + 5`. The 5 seconds absorb cron jitter, so an interval acts in whole minutes.
2. Checks all due monitors at once: `GET` with `redirect: "follow"`, a 10-second `AbortSignal.timeout` and `User-Agent: toesig-monitor/<version>`. The response body is cancelled unread.
3. Counts a final status of 200 to 299 as up. Anything else fails with a reason: `HTTP 503`, `Timed out after 10 s` or `Could not connect: <message>`.
4. Works out each monitor's next state with a pure function (`src/state.ts`):
   - A success while `down` sends a recovery push with the time down, counted from `first_fail_at`. The status becomes `up` and the streak resets.
   - A success at any other time sets `up` and resets the streak.
   - A failure adds to `fail_streak` and sets `first_fail_at` on the first one.
   - When the streak reaches 2 and the status is not already `down`, the status becomes `down` and a down push is sent. Later failures send nothing.
5. Writes everything in one batch, then sends the pushes. Each write applies only while the monitor still exists, is not paused and has the URL that was checked, because a check can take 10 seconds and the admin API may delete, pause or change the monitor meanwhile. A result that no longer applies is dropped with its push. A push that fails is logged and not retried, and the results are already stored.

### Pushes

- A push is a form `POST` to `PUSHOVER_API_URL` (which defaults to `https://api.pushover.net/1/messages.json`) with `token`, `user`, `title`, `message` and `priority`. Priority `1` is high and `0` is normal. A refused answer is logged once with its HTTP status and Pushover's `errors` text, and never retried. A 429 is logged as the month's Pushover quota being used up.
- Down: title `<name> is down`, priority `1`, message with the URL, the reason and the time of the first failure.
- Recovery: title `<name> is up`, priority `0`, message with the URL and how long it was down.
- Weekly: title `Weekly uptime`, priority `0`, one line per monitor, paused ones included, with its uptime over the last 7 days from the `check_hours` counters, or `no checks`. Downs are not counted, because no down history is stored. A missed Monday 06:00 UTC run sends no summary that week. A summary over Pushover's 1,024-character limit is split on whole lines, and the titles become `Weekly uptime (1 of N)` onwards.
- Pushover takes a message of at most 1,024 characters and a title of at most 250. A down or recovery message that is longer is cut to 1,024, ending with `…`. Titles are not cut, because a monitor name is at most 60 characters.
- Log lines never carry `PUSHOVER_TOKEN` or `PUSHOVER_USER`: a network error and a refusal body both have them replaced with `[secret]`.
- Times in pushes are SAST, which is UTC+2 all year, written as `14:05` or `20 October 2026 14:05`.

## Desktop app

- Tauri 2, Svelte 5 runes, Vite, Tailwind 4, shadcn-svelte, `@lucide/svelte`, `tauri-plugin-store`, `tauri-plugin-opener` (opens a monitor's URL in the browser) and Geist from `@fontsource-variable/geist`, following Taskflow (`~/Code/taskflow`). The response-time chart uses `layerchart` with shadcn-svelte's chart wrapper, as Zaimu does.
- Identity: `productName` "Toesig", identifier `com.petrusjohannesmaas.toesig`, Cargo package `toesig`. Never change the identifier, because the data folder follows it.
- The app never runs checks. Every Worker call goes through one Rust command, `api(base_url, method, path, body)`. It adds the API key from the keyring and uses `reqwest` with a 10-second timeout. The key never reaches the webview.
- `src-tauri/src/error.rs` turns failures into `{kind, message, field?}` with these kinds:
  - `no_key`: no API key is saved.
  - `network`: the Worker could not be reached, did not answer within 10 seconds, or answered with a 5xx or another unexpected error status.
  - `rejected_key`: the Worker answered 401.
  - `invalid`: a 400, 404 or 409, with the Worker's message and field. Also a Worker URL that is not `http://` or `https://` (field `workerUrl`), and an answer that is not JSON, which means the URL is not a Toesig Worker.
  - `storage`: the keyring or the store failed.

  The frontend shows `message` as it comes.
- Secrets live in `src-tauri/src/secrets.rs`. Release builds use the keyring service `com.petrusjohannesmaas.toesig` with the entry name `admin-api-key`. End-to-end builds use a file store in `TOESIG_E2E_DIR` instead, so tests never touch the real key.
- Settings live in the store file `settings.json` (`settings.e2e.json` when `VITE_E2E` is set), with the keys `theme`, `accent` and `workerUrl`. Theme and accent work as in Taskflow:
  - `data-theme` on `<html>`, with the themes Light and Dark (default Dark)
  - the libadwaita accents (default Blue), applied through `--accent-bg`
- Screens: Dashboard and Settings, switched by in-memory state as in Taskflow's `navigation.svelte.ts`. The app opens on Settings when no Worker URL or key is saved.
- The header has the logo and "Toesig" on the left. On the right are "Status Page" (disabled, to become SSH later), "Dashboard" and "Settings".
- Dashboard: "Add New Monitor" and the searchable monitor list on the left, and the selected monitor's details on the right, as in `uptime-kuma-ref.jpeg`. There is no Cert Exp. figure. The list and the selected monitor refresh every 30 seconds.
- Status colours: up is green, down is red, paused and pending are grey. A heartbeat bar is green for an up check, red for a failed one and grey where there is no check. The bars show as many checks as fit the width, newest on the right.
- Times show in SAST, 24-hour.
- Window, capabilities and the wdio build setup follow Taskflow (see its DESIGN.md, "Tests" and "End-to-end overrides").
- `npm run desktop:install` uses the standard script from `~/Code/configs/prompts/default-stack.md` with `app_id="toesig"`.

## Tests

| Layer | Command (folder) | Runs |
|---|---|---|
| Worker | `npm test` (`worker/`) | Vitest 5 with `@cloudflare/vitest-plugin` in workerd against a local D1 with the migrations applied. Tests call the Worker's `fetch` and `scheduled` handlers directly, using `createScheduledController` from `cloudflare:test` with a chosen `scheduledTime`. Outbound requests to monitored sites and Pushover are stubbed with `vi.spyOn(globalThis, 'fetch')`. The config binds fixed test values for `PUSHOVER_TOKEN`, `PUSHOVER_USER` and `PUSHOVER_API_URL`, so `worker/.dev.vars` cannot reach a test. |
| Rust unit | `cargo test --manifest-path src-tauri/Cargo.toml` (`desktop/`) | Plain functions. `wiremock` stands in for the Worker in the `api` client tests, and an in-memory secret store stands in for the keyring. |
| Frontend unit and component | `npm test` (`desktop/`) | Vitest 5 in jsdom with `@testing-library/svelte`, and `mockIPC` from `@tauri-apps/api/mocks` faking the Rust commands. |
| End-to-end | `npm run test:e2e` (`desktop/`) | Gherkin scenarios in `desktop/features/` run by WebdriverIO 9 with `@wdio/tauri-service` 1.5 and Cucumber against a debug build with the `wdio` cargo feature, under `GDK_BACKEND=x11 xvfb-run -a`. |

End-to-end runs drive a real Worker. `onPrepare` in `wdio.conf.ts` does the following:
1. It applies the migrations to a temporary local D1 (`wrangler d1 migrations apply DB --local --persist-to <tmp>`).
2. It starts `wrangler dev` from `../worker` on port 8788 with the same `--persist-to` and test values for the secrets.
3. It starts a small Node server (`features/support/sites.ts`) with two parts. Test pages answer 200 or 503 on demand, and a fake Pushover endpoint at `/pushover` reads the form body and records the title, priority and message.

Scenarios run a check by calling `http://127.0.0.1:8788/cdn-cgi/local/scheduled?cron=*+*+*+*+*`, with a `time` parameter to step past an interval. `onComplete` stops both servers and removes the temporary folder. `browser.tauri.mock()` cannot intercept the app's own calls (see Taskflow's DESIGN.md), so scenarios use the real backend.

## Decisions

- 20 October 2026. The interim version is an uptime monitor only, built inside the free-plan limits. It allows at most 20 monitors with intervals of 60 seconds or more. Under 10 are expected until a VPS move.
- 20 October 2026. Check results are packed into one row per monitor per hour (`check_hours`), which holds both the counters and the beats. That costs 2 rows written per check and keeps 30-day figures to 721 reads.
- 20 October 2026. A check follows redirects and counts a final 2xx within 10 seconds as up. This replaces the "no redirects, JSON body" rule of the planned design for now.
- 20 October 2026. A monitor goes down after 2 failed checks in a row and recovers on the first success. Each transition sends one Pushover push.
- 20 October 2026. The push service chosen that day was replaced on 10 November 2026 by Pushover (#21): it limited messages by IP address, and Cloudflare Workers share addresses, so it refused every push.
- 10 November 2026 (#21). Pushover replaces the earlier push service. Its 10,000 free messages a month are counted per account, not per IP address, and Toesig sends far fewer. A down push is priority 1 and bypasses quiet hours; recovery and weekly pushes are priority 0. The emoji tags are dropped, and no sound is sent, so the sound chosen in the Pushover app applies. A failed push is logged and never retried. `PUSHOVER_API_URL` is a var, not a secret, so the end-to-end tests can point it at a fake endpoint.
- 20 October 2026. The desktop app reaches the Worker only through the Rust `api` command, so the key stays in Rust and the webview needs no CSP or CORS exceptions for a user-chosen URL.
- 20 October 2026. Monitors stand alone. Projects, tokens and incidents from the planned design are not built, and a later issue links monitors to projects.
- 21 October 2026 (#1). A check's writes are conditional on the monitor being unchanged since the run read it (still present, not paused, same URL). A delete, pause or URL change during a running check therefore leaves no orphan row, sends no push and keeps the `pending` reset.

## Planned full design (not built)

Agreed in the grilling session on 14 October 2026 (`GRILL-SESSION.md`). It describes the version after the interim uptime monitor. Where it conflicts with the sections above, the sections above describe what runs.

### Architecture and deployment

- Single shared Cloudflare Worker + single D1 database across all personal projects; projects are separated by scoped tokens, not by separate deployments.
- Uptime checks, notification retries, and retention pruning run from one Worker cron: `*/5 * * * *`, with due-row filtering on `last_checked_at`.
- No Cloudflare Access / no custom domain requirement. Provisioning and admin are protected by a single `ADMIN_API_TOKEN` secret (Bearer), set via `wrangler secret`.
- The desktop app consumes the same admin API; it runs checks nowhere.
- Worker exposes an unauthenticated `GET /health` returning 200 + version.
- CORS allowlists `tauri://localhost` and `http://localhost:*` for desktop dev/prod webview; never `*`.
- Desktop stores the admin token in the OS credential store via the Tauri keyring plugin, not a plaintext config file.

### Monitored app contract (Django SDK)

- Python/Django SDK, PEP 621, installs cleanly under `uv`; auto-captures unhandled exceptions via middleware + Django signal, plus optional manual `capture_exception`.
- Fire-and-forget reporting only: 2s default outbound timeout (configurable 1–5s), no local queue; redact secret-like fields; cap events at 64KB client-side (Worker rejects > 256KB with 413).
- Required settings: `API_URL`, `TOKEN`. Optional with defaults: `ENVIRONMENT=production`, `RELEASE=unknown` (from `APP_RELEASE`), `DB_SLUG=primary`, timeout 2s.
- SDK ships a batteries-included health view (wired via `include("monitoring.urls")`) that checks DB connectivity and emits the agreed JSON.
- App health endpoint is a single route (default `/healthz/`) returning `{"status":"ok","checks":{"databases":{"primary":"ok"}}}`.
- Worker checks use HTTPS GET, 10s timeout, no redirects, `User-Agent: toesig-monitor/...`, expecting 2xx + JSON.
- Interpretation: fetch/timeout/invalid/non-2xx → uptime incident only, DB `unknown`; parseable body with app not ok → uptime incident; parseable body with a registered DB's check not `"ok"` → DB incident.

### Data and incidents

- One registered DB asset per project (default slug `primary`, overridable on both app and platform), with its own incident trail.
- Project token is high-entropy random, stored hashed, issued at provisioning.
- Error grouping fingerprint = hash(exception class + normalized top app frame); scoped per (project, environment, fingerprint); occurrences update `count` + `last_seen_at` on an open incident.
- Environments are free-form strings, default `production`; per-environment incidents.
- States: `open → acknowledged → resolved`. Manual ack/resolve supported. Auto-resolve after 3 consecutive successful checks with no new matching error; the counter resets when a new occurrence arrives.
- A new matching error on an acknowledged incident keeps it acknowledged, bumps stats, and resets the success counter.
- Reopen after resolution creates a new incident record.
- Resolving (auto or manual) fires a recovery webhook.

### Notifications

- v1 uses a generic webhook only; email channel deferred.
- Webhooks signed with HMAC-SHA256 using a per-project secret issued and shown once at provisioning; recipients verify via `X-Monitor-Signature`.
- SSRF guard at provisioning and per delivery: HTTPS only + block private/loopback/link-local/metadata addresses.
- Payloads include `event_id`, `incident_id`, `event_type` (`opened`/`recovered`), `reason` (`auto`/`manual`), project, environment, timestamps.
- Delivery retries via cron: exponential backoff, max 5 attempts, then dead-letter in `notification_deliveries`.
- Desktop polls the Worker every 30s (configurable) rather than streaming.

### Operations and retention

- Retention: prune `check_results` at 30 days, `error_events` at 90 days; keep incidents and notification deliveries indefinitely.
- Provisioning source of truth is the Worker admin API; the desktop and any CLI/curl clients consume it.
- Monitoring failures never block application requests.
- Initial scope remains as in [`README.md`](./README.md): personal use, generic webhook first, excludes tracing/metrics/log aggregation/multi-user/complex alerting.
