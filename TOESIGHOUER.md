# Toesighouer

Toesighouer is the part of Toesig that runs on every production server. It is planned and not built. This file holds everything decided about it so far, collected on 26 October 2026 from `prompts/default-stack.md` in the configs repo (the deploy webhook, decided 24 October 2026) and from app 3 of `APPS.md` in `ds-poc` (the audit and event log). `prompts/default-stack.md` still describes what each stack expects from Toesighouer. This file is where its own design grows.

## Why it comes first

Every server stack deploys through Toesighouer. The SEO, Classic, Standalone API and TUI test apps in `ds-poc` all need it for their deploy, rollback and install steps, so it has to exist before those tests can run end to end. The Desktop test app does not need it.

## What it does

Toesighouer has three jobs on a server:

1. It receives the deploy webhook for every stack on that server and starts each deploy.
2. It keeps the server's audit and event log, which never leaves the server.
3. It sends the Toesig Worker health and alert signals only, such as uptime, a failed deploy or a failed backup. It never sends personal data or error details.

It is a Rust binary built on the Standalone API stack (the `api-stack` skill): axum, SQLite in WAL mode behind the `Store` trait, utoipa, and RFC 9457 errors. The stack's production rules apply. It runs under its own Linux account, listens on a Unix socket behind Caddy on its own hostname, and uses port 443, so it opens no new port.

The code goes in a `toesighouer/` folder in this repo, beside `worker/` and `desktop/`.

## The deploy webhook

From the Deployment sections of the SEO and Classic stacks in `prompts/default-stack.md`.

1. A merge to `main` in a client repo builds a release asset with a SHA-256 checksum file and publishes a GitHub release.
2. The CI job's last step calls the webhook. The request carries only a token, kept as a GitHub secret on that repo. It names nothing to fetch.
3. Toesighouer runs unprivileged. It compares the token in constant time against a list of hashes, finds which repo and account the token belongs to on the server's own list, writes a request file to a spool folder and answers 202.
4. A systemd path unit sees the file and starts a one-off deploy job as that app's unprivileged account (the client's account on the SEO server, `deploy` on a Classic VPS).
5. The job downloads the latest release asset with a read-only token for that repo, checks the checksum and unpacks it into a new release folder. It runs the stack's steps, points `current` at the new release and restarts the service.
6. The server keeps the last five releases. To roll back, point `current` at an earlier release and restart. A deploy never rolls data back.

One token belongs to one repo, so a stolen token can only repeat a deploy of what is already in that repo.

The steps after unpacking differ per stack:

| Stack | Steps |
|---|---|
| SEO | `seo-forms check` on the release, switch `current`, restart `seo-forms@<client>` |
| Classic | Install the wheels with hashes, copy the database with `sqlite3 .backup` to `backups/pre-<commit>.sqlite3`, `migrate`, `collectstatic`, switch `current`, restart |
| Standalone API | `NAME backup`, `NAME migrate`, switch `current`, restart |
| TUI | Install mode: unpack into `/opt/NAME/releases/<tag>/` and point `/usr/local/bin/NAME` at it. No service and nothing to restart. Not designed yet. |

## The audit and event log

From app 3 of `ds-poc/APPS.md`, where it started as the Standalone API test app.

- An append-only JSON API. It accepts structured audit events: actor, action, resource and optional metadata.
- It answers queries by actor, action, resource or time range.
- Every route under `/v1/` needs an API key, created with `toesighouer key create --label LABEL`.
- Events cannot be updated or deleted.
- Every error is RFC 9457 problem details.
- utoipa generates the OpenAPI document, and a test keeps the committed `openapi.json` in sync with it.
- The log stays on the server, in South Africa.

Mock data for tests: 8 to 10 API keys with different labels, and 300 to 500 audit events covering common actions (`user.login`, `document.created`, `payment.failed`, `permission.changed` and so on) across several actors and time ranges.

## Signals to the Toesig Worker

The Worker today is an HTTP uptime monitor with ntfy pushes (`DESIGN.md`). Toesighouer can use it in two steps.

1. **Uptime, with no Worker change.** Add each server's Toesighouer `/healthz` address as a monitor in the desktop app. The Worker checks it every minute and pushes to ntfy when it goes down. Each server uses one of the 20 monitors.
2. **Alerts, with a Worker change.** A failed deploy, a failed backup or a Caddy certificate renewal failure needs a new Worker route that accepts a signal from a server and sends an ntfy push. That route needs a token per server, which overlaps with the project tokens in "Planned full design" in `DESIGN.md`. A signal holds the server name, the kind of failure and a time, and nothing from the log.

## Validation

Adapted from the end-to-end checks of app 3 in `ds-poc/APPS.md`. Run them on the `mock-it-trust` test container on `runner`.

1. Provision `toesighouer/` with the `api-stack` skill. Confirm the `Store` trait isolation, the SQLite WAL settings and `SQLX_OFFLINE`.
2. Run the full test suite (`make test`): unit tests, route tests on the memory store, and the store contract suite against both adapters.
3. Confirm that `cargo deny check` and clippy pass.
4. Install Toesighouer on `mock-it-trust` under its own Linux account, behind Caddy on a Unix socket.
5. Create an API key with `toesighouer key create --label test`.
6. POST a batch of events and confirm the query endpoints return them correctly.
7. Call the endpoints with a missing or invalid key and with malformed payloads, and confirm the RFC 9457 responses.
8. Confirm `/openapi.json` matches the committed file.
9. Call the webhook with a valid token, a wrong token and no token. Confirm the spool file, the 202 and the refusals, and that the deploy job runs as the app's account.
10. Run `toesighouer backup` (`VACUUM INTO`) and copy the file to the `mock-s3` bucket.
11. Restore the backup on a fresh instance, restart the service, and confirm every event and API key is still there.
12. Add the `/healthz` address as a Toesig monitor, stop the service, and confirm the down push arrives.

## Open questions

- How Toesighouer itself is installed and upgraded. It cannot deploy its own first install through its own webhook. The server setup script in the Open items of `prompts/default-stack.md` is a candidate.
- Who writes audit events: Toesighouer only (deploys, backups), or the apps on the same server as well, and how an app reaches the log.
- How long the audit log is kept, given that events cannot be deleted.
- Whether the webhook and the audit log are one binary or two, since the webhook faces the internet and the log does not.
- Where the server's token list and the systemd path unit live, and how a new repo is added to a server.
- The TUI install mode.
