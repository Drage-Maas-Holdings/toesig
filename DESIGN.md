# Design Summary — Lightweight Application Monitoring

Agreed design decisions from the grilling session. Treat as the living specification for v1; deviations should be deliberate.

## Architecture & Deployment

- Single shared Cloudflare Worker + single D1 database across all personal projects; projects are separated by scoped tokens, not by separate deployments.
- Uptime checks, notification retries, and retention pruning run from one Worker cron: `*/5 * * * *`, with due-row filtering on `last_checked_at`.
- No Cloudflare Access / no custom domain requirement. Provisioning and admin are protected by a single `ADMIN_API_TOKEN` secret (Bearer), set via `wrangler secret`.
- The desktop app consumes the same admin API; it runs checks nowhere.
- Worker exposes an unauthenticated `GET /health` returning 200 + version.
- CORS allowlists `tauri://localhost` and `http://localhost:*` for desktop dev/prod webview; never `*`.
- Desktop stores the admin token in the OS credential store via the Tauri keyring plugin, not a plaintext config file.

## Monitored App Contract (Django SDK)

- Python/Django SDK, PEP 621, installs cleanly under `uv`; auto-captures unhandled exceptions via middleware + Django signal, plus optional manual `capture_exception`.
- Fire-and-forget reporting only: 2s default outbound timeout (configurable 1–5s), no local queue; redact secret-like fields; cap events at 64KB client-side (Worker rejects > 256KB with 413).
- Required settings: `API_URL`, `TOKEN`. Optional with defaults: `ENVIRONMENT=production`, `RELEASE=unknown` (from `APP_RELEASE`), `DB_SLUG=primary`, timeout 2s.
- SDK ships a batteries-included health view (wired via `include("monitoring.urls")`) that checks DB connectivity and emits the agreed JSON.
- App health endpoint is a single route (default `/healthz/`) returning `{"status":"ok","checks":{"databases":{"primary":"ok"}}}`.
- Worker checks use HTTPS GET, 10s timeout, no redirects, `User-Agent: toesig-monitor/...`, expecting 2xx + JSON.
- Interpretation: fetch/timeout/invalid/non-2xx → uptime incident only, DB `unknown`; parseable body with app not ok → uptime incident; parseable body with a registered DB's check not `"ok"` → DB incident.

## Data & Incidents

- One registered DB asset per project (default slug `primary`, overridable on both app and platform), with its own incident trail.
- Project token is high-entropy random, stored hashed, issued at provisioning.
- Error grouping fingerprint = hash(exception class + normalized top app frame); scoped per (project, environment, fingerprint); occurrences update `count` + `last_seen_at` on an open incident.
- Environments are free-form strings, default `production`; per-environment incidents.
- States: `open → acknowledged → resolved`. Manual ack/resolve supported. Auto-resolve after 3 consecutive successful checks with no new matching error; the counter resets when a new occurrence arrives.
- A new matching error on an acknowledged incident keeps it acknowledged, bumps stats, and resets the success counter.
- Reopen after resolution creates a new incident record.
- Resolving (auto or manual) fires a recovery webhook.

## Notifications

- v1 uses a generic webhook only; email channel deferred.
- Webhooks signed with HMAC-SHA256 using a per-project secret issued and shown once at provisioning; recipients verify via `X-Monitor-Signature`.
- SSRF guard at provisioning and per delivery: HTTPS only + block private/loopback/link-local/metadata addresses.
- Payloads include `event_id`, `incident_id`, `event_type` (`opened`/`recovered`), `reason` (`auto`/`manual`), project, environment, timestamps.
- Delivery retries via cron: exponential backoff, max 5 attempts, then dead-letter in `notification_deliveries`.
- Desktop polls the Worker every 30s (configurable) rather than streaming.

## Operations & Retention

- Retention: prune `check_results` at 30 days, `error_events` at 90 days; keep incidents and notification deliveries indefinitely.
- Provisioning source of truth is the Worker admin API; the desktop and any CLI/curl clients consume it.
- Monitoring failures never block application requests.
- Initial scope remains as in [`README.md`](./README.md): personal use, generic webhook first, excludes tracing/metrics/log aggregation/multi-user/complex alerting.
---

Write completed.<|end|><|start|>startup<|channel|>analysis<|message|>Now write README. Need ensure not too huge but enough. Let's craft.<|end|><|start|>director to=write<|channel|>analysis <|constrain|>xml<|message|><rfl:parameter name="path">
/home/pjmaas/Code/toesig/README.md