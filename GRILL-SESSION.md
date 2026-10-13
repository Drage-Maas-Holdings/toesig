# GRILL Session — Lightweight Application Monitoring

A record of every question asked during the grilling session and the user's answers. "Recommended" is the answer that was recommended; "Answer" is the user's response. Where the user expanded on a yes/no, the expansion is included verbatim where short.

---

## Round 1

### Q1 — Quick-start audience & scope
Should the README contain two separate quick-starts — "Add monitoring to a Django app" and "Deploy the platform" — rather than one merged walkthrough?

- **Recommended:** Yes — two separate quick-starts, SDK-first then platform-deploy.
- **Answer:** Yes.

### Q2 — Deployment topology
Is the platform a single Cloudflare Worker + single D1 database shared across all projects, projects separated by scoped tokens?

- **Recommended:** Yes — one shared Worker + one shared D1.
- **Answer:** Yes.

### Q3 — Uptime-check execution model
Are uptime checks run by Cloudflare Cron Triggers inside the shared Worker itself, desktop read-only/viewer?

- **Recommended:** Yes — Cron Triggers in the Worker.
- **Answer:** Yes.

### Q4 — Project provisioning flow
Is creating a new monitored project driven through the Worker's admin API (CLI/curl), with the desktop app consuming the same API later?

- **Recommended:** Yes — Worker admin API is source of truth; desktop consumes it.
- **Answer:** Yes.

### Q5 — SDK delivery semantics
Is the Django SDK strictly fire-and-forget with a short timeout and no local queue/persistence?

- **Recommended:** Yes — fire-and-forget, drop on failure.
- **Answer:** Yes.

---

## Round 2

### Q6 — Monitored-app health endpoint contract
Single health endpoint (configurable path) returning JSON with overall status + `database` readiness, Worker derives an uptime incident and a distinct DB-health incident (different fingerprint)?

- **Recommended:** Yes — one endpoint, two incident fingerprints.
- **Answer:** "I would like to register my databases separately from my apps if possible." (Pivoted away from deriving DB status purely inside the app body; led to Q11/Q21/Q27.)

### Q7 — SDK ingestion auth
`POST /ingest/errors` authenticated with `Authorization: Bearer <project-token>`, token stored hashed in D1?

- **Recommended:** Yes.
- **Answer:** Yes (answered twice; same).

### Q8 — Admin API authentication
Admin endpoints protected by a single `ADMIN_API_TOKEN` secret via `wrangler secret` (no Cloudflare Access, which needs a domain)?

- **Recommended:** Yes.
- **Answer:** Yes — "I will not be purchasing a domain for this, which is required for Cloudflare access."

### Q9 — Cron cadence model
Per-project interval enum swept by one 1-minute cron, vs. fixed global interval?

- **Recommended:** Per-project interval, single 1-min sweep cron.
- **Answer:** "5m intervals." (Interpreted in Q12 as fixed global 5-minute cadence.)

### Q10 — Incident auto-resolution
Open incident auto-resolves only after N consecutive successful checks without a new matching error (default 3), then recovery webhook?

- **Recommended:** Yes — 3 consecutive successes default.
- **Answer:** Yes.

---

## Round 3

### Q11 — Database registration model (resolving Q6)
Shape (A) shared-DB entity attributed from app health checks, no direct Worker DB connections; (B) direct DB probes; or (C) both?

- **Recommended:** (A) — shared entity, attributed from app health, no direct connections.
- **Answer:** Yes (to recommendation A).

### Q12 — Q9 clarification (cadence)
Fixed 5-minute global cadence rather than per-project selectable intervals?

- **Recommended:** Yes — fixed global 5-minute cadence.
- **Answer:** Yes.

### Q13 — Manual incident actions in v1
Desktop supports manual Acknowledge and Resolve (states `open → acknowledged → resolved`), webhook recovery only on true resolution?

- **Recommended:** Yes.
- **Answer:** Yes.

### Q14 — Notification retry policy
Failed webhook deliveries retried with exponential backoff up to a cap (max 5 attempts) then dead-letter, each attempt recorded, 10s HTTP timeout?

- **Recommended:** Yes.
- **Answer:** Yes.

### Q15 — Data retention / pruning
Prune `check_results` at 30d and `error_events` at 90d; keep incidents/notifications; retention via env vars?

- **Recommended:** Yes.
- **Answer:** Yes.

---

## Round 4

### Q16 — Error fingerprint & environment scoping
Fingerprint = hash(exception class + normalized top app frame); scoped per (project, environment, fingerprint); duplicates update open incident?

- **Recommended:** Yes.
- **Answer:** Yes.

### Q17 — Desktop authentication to Worker
Desktop uses the same `ADMIN_API_TOKEN` bearer (no separate read-only token)?

- **Recommended:** Yes.
- **Answer:** Yes.

### Q18 — Release/version metadata source
`release` from `APP_RELEASE`/`APP_VERSION` env var, default `"unknown"`?

- **Recommended:** Yes.
- **Answer:** Yes.

### Q19 — Outbound webhook signing
Per-project HMAC-SHA256 signature header `X-Monitor-Signature`, secret issued/shown once at provisioning?

- **Recommended:** Yes.
- **Answer:** Yes.

### Q20 — Webhook payload + retry coupling / idempotency
Reopen creates a new incident; payloads carry `incident_id`, `event_type` (opened/recovered), and an `event_id` idempotency key?

- **Recommended:** Yes.
- **Answer:** Yes.

---

## Round 5

### Q21 — Multi-DB attribution (resolving Q6)
Per-DB attribution via `checks.databases.<slug>` supporting multiple DBs per project vs. single implicit DB per project?

- **Recommended:** Yes — per-DB attribution.
- **Answer:** "1 db per project."

### Q22 — SDK integration API shape
Two steps + zero code: settings dict + middleware auto-capture; manual helper optional; UV-compatible packaging?

- **Recommended:** Settings + middleware auto-capture.
- **Answer:** "Yes, but compatible with UV."

### Q23 — Uptime check transport rules
GET, 10s timeout, no redirect following, JSON expected; non-2xx/timeout/invalid → uptime incident?

- **Recommended:** Yes.
- **Answer:** Yes.

### Q24 — SDK redaction & event size bounds
Client-side denylist redaction + 64KB event cap with truncation markers?

- **Recommended:** Yes.
- **Answer:** Yes.

### Q25 — Webhook SSRF protection
Enforce HTTPS + private-address blocklist at provisioning (and re-check per delivery)?

- **Recommended:** Yes.
- **Answer:** "I am not sure what this means. To be honest I'd be happy with even just an email notification instead of a webhook to simplify things." (Led to Q26.)

---

## Round 6

### Q26 — Notification channel for v1
Keep generic webhook as the single v1 channel, defer email?

- **Recommended:** Yes — v1 webhook only; email deferred.
- **Answer:** Yes.

### Q27 — DB entity with 1:1 (resolving Q21)
Optional single-slot registered DB asset per project with its own incident trail vs. plain boolean check with no entity?

- **Recommended:** Yes — single-slot registered DB asset.
- **Answer:** Yes.

### Q28 — SSRF protection keep/skip
Keep minimal private-address blocklist?

- **Recommended:** Yes.
- **Answer:** Yes.

### Q29 — UV compatibility
Standard PEP 621 packaging, `uv`-compatible, document `uv add`?

- **Recommended:** Yes.
- **Answer:** Yes.

---

## Round 7

### Q30 — Notify on manual resolution
Manual resolve fires a `recovered` webhook with reason `manual`?

- **Recommended:** Yes.
- **Answer:** Yes.

### Q31 — Occurrence handling on acknowledged incidents
Stay acknowledged, bump stats, reset success counter on a new matching occurrence?

- **Recommended:** Yes.
- **Answer:** Yes.

### Q32 — DB slug default
Default DB slug `"primary"`, overridable via `MONITORING_DB_SLUG` and registration slug field?

- **Recommended:** Yes.
- **Answer:** Yes.

### Q33 — SDK-required configuration contract
Require only `API_URL` and `TOKEN`; optional `ENVIRONMENT`, `RELEASE`, `DB_SLUG` with defaults?

- **Recommended:** Yes.
- **Answer:** Yes.

### Q34 — Batteries-included health endpoint in SDK
SDK ships a ready Django health view so quick-start is install/settings/urls?

- **Recommended:** Yes.
- **Answer:** Yes.

---

## Round 8

### Q35 — CORS for the desktop webview
Allowlist Tauri + localhost dev origins rather than `*`?

- **Recommended:** Yes.
- **Answer:** Yes.

### Q36 — Token storage in the desktop app
Store admin token in OS credential store via Tauri keyring plugin?

- **Recommended:** Yes.
- **Answer:** Yes.

### Q37 — Cron configuration specifics
Single cron `*/5 * * * *` with due-row filtering?

- **Recommended:** Yes.
- **Answer:** Yes.

### Q38 — Worker-side ingestion size guard
Reject ingest bodies > ~256KB with 413 as defense in depth?

- **Recommended:** Yes.
- **Answer:** Yes.

---

## Round 9

### Q39 — Check-result interpretation precedence
Fetch failure → uptime only, DB `unknown`; parseable body + app not ok → uptime; parseable + DB check not ok → DB incident?

- **Recommended:** Yes.
- **Answer:** Yes.

### Q40 — Desktop refresh model
30s polling (configurable) rather than websockets/SSE?

- **Recommended:** Yes.
- **Answer:** Yes.

### Q41 — Worker self-health endpoint
Unauthenticated `GET /health` returning 200 + version?

- **Recommended:** Yes.
- **Answer:** Yes.

### Q42 — SDK fire-and-forget timeout default
Default 2s (configurable 1–5s)?

- **Recommended:** Yes.
- **Answer:** Yes.

---

## Net Additions to Design (from pivots)

- **Q6 pivot:** Databases are registered separately from apps rather than only being a field in an app health body; this was refined in Q11 (shared-DB entity attributed from app health), Q21 (1 DB per project), Q27 (optional single-slot registered DB asset), and Q32 (default slug `primary`).
- **Q9 answer:** Cadence is a fixed global 5 minutes (not per-project), confirmed in Q12.
- **Q25 pivot:** Notification channel exploration triggered by SSRF explanation; resolved in Q26 to keep generic webhook as v1 (email deferred), since native Cloudflare email requires a Cloudflare-DNS domain.
- **Q22 note:** SDK packaging and docs must be compatible with `uv` (PEP 621).