# Lightweight Application Monitoring

A lightweight, self-hosted-feeling monitoring platform for tracking application errors, service uptime, and database health across personal projects — without the complexity or overhead of traditional observability stacks.

The project consists of three core components:

- **Python SDK:** A reusable SDK for integrating monitoring into Django applications. It captures exceptions, records deployment metadata, and reports errors without blocking application requests.
- **Cloudflare Worker API:** A serverless backend responsible for event ingestion, health checks, incident management, and webhook notifications. Cloudflare D1 provides persistent storage for projects, errors, check results, incidents, and notification deliveries.
- **Tauri Desktop App:** A lightweight desktop dashboard for viewing application health, investigating errors, tracking incidents, and managing monitored services.

## Core Features

- **Error Tracking:** Capture and group recurring application exceptions into actionable incidents.
- **Uptime Monitoring:** Periodically check application health endpoints and track availability and response times.
- **Database Health:** Detect database connectivity failures through application readiness checks.
- **Incident Management:** Automatically create, deduplicate, acknowledge, and resolve incidents as conditions change.
- **Notifications:** Send webhook notifications when incidents open or recover, with persistent delivery tracking and retries.
- **Deployment Visibility:** Associate errors with environments and release versions to help identify regressions.

## Design Principles

- **Minimal by design:** Focus on errors, uptime, and incidents rather than building a general-purpose observability platform.
- **Low operational overhead:** Use Cloudflare Workers and D1 to avoid maintaining dedicated monitoring servers and databases.
- **Reusable integration:** Make adding monitoring to a new Django project as simple as installing the SDK and configuring a token.
- **Resilient by default:** Monitoring failures must never interfere with application availability. Events are bounded, delivery is best-effort, and notifications are retried independently.
- **Privacy and security:** Use project-scoped credentials, redact sensitive data, and protect health-check and webhook targets.
- **Incident-driven:** Prioritize actionable incidents and recovery notifications over overwhelming dashboards with raw telemetry.

## Deployment Model

The whole platform runs as **one shared Cloudflare Worker over one shared D1 database**, no custom domain required. Projects are separated by scoped tokens, not by separate deployments.

- **Worker + D1 (single deployment):** Hosted on your Cloudflare account on a `*.workers.dev` URL. Cron runs every 5 minutes for uptime checks, notification retries, and retention.
- **Admin boundary:** A single `ADMIN_API_TOKEN` (set via `wrangler secret`) protects provisioning. The desktop app and any CLI/curl client use this same token.
- **Per-project:** Each project gets its own ingest token, webhook URL + signing secret, and (optionally) one registered database asset. Uptime checks use a fixed 5-minute cadence.
- **Monitored apps** keep running normal traffic; checks happen from the Worker against each app's health URL.
- **Desktop app** is a viewer + incident-action client only — it never runs checks or holds database credentials.

## Initial Scope

The proof of concept targets personal use across multiple Django applications, with a generic webhook as the initial notification channel. It uses a Cloudflare Worker API, D1 storage, a Python SDK, and a Tauri desktop application.

The initial release deliberately excludes distributed tracing interfaces, advanced metrics, centralized log aggregation, multi-user account management, and complex alerting rules.

**The goal is simple:** know when an application or its database is failing, understand what went wrong, and be notified when action is needed — through one small, maintainable monitoring tool.

## Quick Start

### 1. Add monitoring to a Django app (5–10 min)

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

### 2. Deploy the platform (15–30 min)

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

## API Surface (initial)

- `POST /ingest/errors` — Bearer project token; ingest one error event.
- `GET /health` — unauthenticated Worker self-health.
- `GET|POST /admin/projects[...]` — Bearer admin token; provisioning and management.
- `GET /incidents`, `POST /incidents/:id/acknowledge`, `POST /incidents/:id/resolve` — Bearer admin token.

## Further Detail

See [`DESIGN.md`](./DESIGN.md) for the full agreed specification (data model, incident lifecycle, retry/retention rules, and security constraints).