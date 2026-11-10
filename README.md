# Toesig

Toesig watches web addresses and tells you when one goes down. This is the interim version. It does one job: uptime monitoring with a push to your phone. The full platform, with the Django SDK, error tracking and incidents, is described under "Planned" at the end.

## What the interim version does

- A Cloudflare Worker checks up to 20 web addresses, each at its own interval of 60 seconds or more.
- A monitor is down after 2 failed checks in a row. The Worker then sends a push through Pushover, and sends another when the address works again, with the time it was down.
- On Mondays at 08:00 SAST the Worker sends a weekly summary with each monitor's uptime over the last 7 days.
- The desktop app shows each monitor's uptime, heartbeats and response times, and adds, edits, pauses and deletes monitors.
- Everything runs on the Cloudflare free plan. The Worker reads and writes one D1 database.

[`DESIGN.md`](./DESIGN.md) has the full specification of this version, including the admin API and the free-plan budget.

## Folders

- `worker/` is the Cloudflare Worker. Its tests run in the Workers runtime against a local D1 database.
- `desktop/` is the Tauri app, written in Svelte. It talks to the Worker through one Rust command, so the admin token never reaches the page.

## Before you start

- Node.js with npm, and the Rust toolchain with the Tauri prerequisites for Linux, to build the app.
- A Cloudflare account on the free plan. The free plan allows 5 cron triggers per account, shared with your other Workers, and Toesig uses one. If the deploy fails for that reason, remove a trigger you no longer need first.
- The Pushover app on your phone.

## Run the tests

Run these before you deploy.

```bash
cd worker && npm install && npm test
cd ../desktop && npm install
npm test
cargo test --manifest-path src-tauri/Cargo.toml
npm run test:e2e
```

The end-to-end tests start a local Worker from `worker/`, with the wrangler installed there, and a small server that stands in for the monitored sites and for Pushover. Run `npm install` in `worker/` first. The tests need no Cloudflare login.

## Deploy the Worker

Run every command in this section from `worker/`. You run them yourself, because they use your Cloudflare login and your secrets.

1. Sign in to Cloudflare.

   ```bash
   npx wrangler login
   ```

2. Create the database.

   ```bash
   npx wrangler d1 create toesig
   ```

   Copy the `database_id` it prints into `wrangler.jsonc`, in place of the id that is there. Commit the file. The id is not a secret.

3. Create the tables in the live database.

   ```bash
   npx wrangler d1 migrations apply DB --remote
   ```

4. Make the admin token, and get the two Pushover values. None goes into the repository.

   ```bash
   openssl rand -hex 32            # the admin token
   ```

   Keep the admin token in your password manager. Then create an application in your Pushover account: its application token is `PUSHOVER_TOKEN`, and the user key on the Pushover dashboard is `PUSHOVER_USER`.

5. Store the secrets in the Worker. Each command asks you to paste the value.

   ```bash
   npx wrangler secret put ADMIN_API_TOKEN   # the admin token
   npx wrangler secret put PUSHOVER_TOKEN    # the application token
   npx wrangler secret put PUSHOVER_USER     # your user key
   ```

6. Deploy.

   ```bash
   npm run deploy
   ```

   Wrangler prints the Worker's address, which looks like `https://toesig.<your-subdomain>.workers.dev`.

7. Check that it is running. This needs no token.

   ```bash
   curl https://toesig.<your-subdomain>.workers.dev/health
   ```

   The answer is `{"status":"ok","version":"0.1.0"}`.

## Get the pushes on your phone

Install the Pushover app and sign in with the account the application belongs to. The Worker sends to that account, up to 10,000 messages a month on the free plan.

## Install the app

Run this from `desktop/`.

```bash
npm install
npm run desktop:install
```

The script builds a release binary and installs it for your user, with a launcher entry. It needs no sudo. It copies the app's data folder to a backup first, and it asks you to close Toesig if it is running. Run the command again after any change to the app.

Open Toesig from the launcher. It opens on Settings the first time. Enter the Worker's address and the admin token, then choose Save. Settings shows "Connected" when the Worker accepts the token. The app keeps the token in the system credential store and never in the settings file.

## Check that a real alert reaches you

1. In the app, choose Add New Monitor. Give it a page you control and leave the interval at 60 seconds.
2. Edit the monitor and change its address to a path that does not exist on that site. A 404 counts as a failed check.
3. About 2 minutes later, a push titled "<name> is down" arrives on your phone.
4. Edit the address back. Within a minute or two a push titled "<name> is up" arrives, with the time it was down.
5. Delete the test monitor.

## Limits

- 20 monitors. The 21st is refused with "Toesig is limited to 20 monitors."
- Only HTTP and HTTPS addresses. A check follows redirects, waits up to 10 seconds, and counts a final status of 200 to 299 as up.
- A push is at most 1,024 characters. A longer down or recovery message is cut and ends with "...". A push that Pushover does not accept is logged and not retried.
- Check results older than 30 days are deleted at 00:00 UTC.

## Planned

The sections below describe the full platform. None of it is built yet.

### Toesighouer

Toesighouer is the part of Toesig that runs on every production server. It receives the deploy webhook for the SEO, Classic and Standalone API stacks, keeps the server's audit and event log on the server, and sends this Worker health and alert signals only. The server stacks in the configs repo deploy through it, so it is built before them. [`TOESIGHOUER.md`](./TOESIGHOUER.md) has its design and open questions.

### Lightweight Application Monitoring

A lightweight, self-hosted-feeling monitoring platform for tracking application errors, service uptime, and database health across personal projects — without the complexity or overhead of traditional observability stacks.

The project consists of three core components:

- **Python SDK:** A reusable SDK for integrating monitoring into Django applications. It captures exceptions, records deployment metadata, and reports errors without blocking application requests.
- **Cloudflare Worker API:** A serverless backend responsible for event ingestion, health checks, incident management, and webhook notifications. Cloudflare D1 provides persistent storage for projects, errors, check results, incidents, and notification deliveries.
- **Tauri Desktop App:** A lightweight desktop dashboard for viewing application health, investigating errors, tracking incidents, and managing monitored services.

#### Core Features

- **Error Tracking:** Capture and group recurring application exceptions into actionable incidents.
- **Uptime Monitoring:** Periodically check application health endpoints and track availability and response times.
- **Database Health:** Detect database connectivity failures through application readiness checks.
- **Incident Management:** Automatically create, deduplicate, acknowledge, and resolve incidents as conditions change.
- **Notifications:** Send webhook notifications when incidents open or recover, with persistent delivery tracking and retries.
- **Deployment Visibility:** Associate errors with environments and release versions to help identify regressions.

#### Design Principles

- **Minimal by design:** Focus on errors, uptime, and incidents rather than building a general-purpose observability platform.
- **Low operational overhead:** Use Cloudflare Workers and D1 to avoid maintaining dedicated monitoring servers and databases.
- **Reusable integration:** Make adding monitoring to a new Django project as simple as installing the SDK and configuring a token.
- **Resilient by default:** Monitoring failures must never interfere with application availability. Events are bounded, delivery is best-effort, and notifications are retried independently.
- **Privacy and security:** Use project-scoped credentials, redact sensitive data, and protect health-check and webhook targets.
- **Incident-driven:** Prioritize actionable incidents and recovery notifications over overwhelming dashboards with raw telemetry.

#### Deployment Model

The whole platform runs as **one shared Cloudflare Worker over one shared D1 database**, no custom domain required. Projects are separated by scoped tokens, not by separate deployments.

- **Worker + D1 (single deployment):** Hosted on your Cloudflare account on a `*.workers.dev` URL. Cron runs every 5 minutes for uptime checks, notification retries, and retention.
- **Admin boundary:** A single `ADMIN_API_TOKEN` (set via `wrangler secret`) protects provisioning. The desktop app and any CLI/curl client use this same token.
- **Per-project:** Each project gets its own ingest token, webhook URL + signing secret, and (optionally) one registered database asset. Uptime checks use a fixed 5-minute cadence.
- **Monitored apps** keep running normal traffic; checks happen from the Worker against each app's health URL.
- **Desktop app** is a viewer + incident-action client only — it never runs checks or holds database credentials.

#### Initial Scope

The proof of concept targets personal use across multiple Django applications, with a generic webhook as the initial notification channel. It uses a Cloudflare Worker API, D1 storage, a Python SDK, and a Tauri desktop application.

The initial release deliberately excludes distributed tracing interfaces, advanced metrics, centralized log aggregation, multi-user account management, and complex alerting rules.

**The goal is simple:** know when an application or its database is failing, understand what went wrong, and be notified when action is needed — through one small, maintainable monitoring tool.

#### Quick Start

##### 1. Add monitoring to a Django app (5–10 min)

Prerequisites: the Worker from section 2 is deployed (or you have an `API_URL` + token from someone who did), and your app can reach it over HTTPS.

1. **Install the SDK** (from the repository's `sdk/` directory):

   ```bash
   cd your-django-project
   uv add ../toesig/sdk
   ```

2. **Configure** in `settings.py` (tokens via environment, never committed):

   ```python
   import os
   MONITORING = {
       "API_URL": os.environ["MONITORING_API_URL"],      # https://<worker>.workers.dev
       "TOKEN": os.environ["MONITORING_TOKEN"],          # project token from provisioning
       "ENVIRONMENT": os.environ.get("MONITORING_ENV", "production"),
       "RELEASE": os.environ.get("APP_RELEASE", "unknown"),
       "DB_SLUG": os.environ.get("MONITORING_DB_SLUG", "primary"),
   }
   MIDDLEWARE = [
       # ...
       "monitoring.middleware.MonitoringMiddleware",
   ]
   ```

3. **Expose a health endpoint** (uses the SDK's view under slug `primary`):

   ```python
   # urls.py
   from django.urls import path, include
   urlpatterns = [
       path("healthz/", include("monitoring.urls")),
       # ...
   ]
   ```

4. **Export release + token and run**:

   ```bash
   export MONITORING_API_URL=https://<worker>.workers.dev
   export MONITORING_TOKEN=...           # from project provisioning
   export APP_RELEASE=$(git rev-parse --short HEAD)
   python manage.py runserver
   ```

5. Trigger an error (or hit `/healthz/`); within 5 minutes an incident appears in the desktop app and a webhook fires.

##### 2. Deploy the platform (15–30 min)

1. **Create the Worker project** (Node + Wrangler installed):

   ```bash
   npm create cloudflare@latest monitoring-worker
   cd monitoring-worker
   ```

2. **Provision D1** and bind it:

   ```bash
   wrangler d1 create monitoring
   # copy the database_id into wrangler.toml under [[d1_databases]]
   wrangler d1 migrations apply monitoring --remote
   ```

3. **Set the admin secret**:

   ```bash
   openssl rand -hex 32 | tr -d '\n' | wrangler secret put ADMIN_API_TOKEN
   ```

4. **Configure the 5-minute cron** in `wrangler.toml`:

   ```toml
   [triggers]
   crons = ["*/5 * * * *"]
   ```

5. **Deploy**:

   ```bash
   wrangler deploy
   ```

6. **Create your first project** (admin API is the source of truth):

   ```bash
   curl -X POST https://<worker>.workers.dev/admin/projects \
     -H "Authorization: Bearer $ADMIN_API_TOKEN" \
     -H "Content-Type: application/json" \
     -d '{
       "name": "my-django-app",
       "environment": "production",
       "health_url": "https://app.example.com/healthz/",
       "webhook_url": "https://hooks.example.com/monitoring",
       "webhook_secret": "whsec_..."
     }'
   # Response includes the project ingest token → set as MONITORING_TOKEN in the app.
   ```

7. **Run the desktop app**, point it at `<worker>.workers.dev`, and enter the admin token (stored in the OS keyring). The project, its checks, incidents, and notification deliveries appear.

#### API Surface (initial)

- `POST /ingest/errors` — Bearer project token; ingest one error event.
- `GET /health` — unauthenticated Worker self-health.
- `GET|POST /admin/projects[...]` — Bearer admin token; provisioning and management.
- `GET /incidents`, `POST /incidents/:id/acknowledge`, `POST /incidents/:id/resolve` — Bearer admin token.

#### Further Detail

See [`DESIGN.md`](./DESIGN.md) for the full agreed specification (data model, incident lifecycle, retry/retention rules, and security constraints).
