# Toesighouer

Toesighouer is the part of Toesig that runs on every production server. The deploy webhook is built, in `toesighouer/` (#12). The audit and event log and the alert signals are planned. This file holds everything decided about it so far, collected on 26 October 2026 from `prompts/default-stack.md` in the configs repo (the deploy webhook, decided 24 October 2026) and from app 3 of `APPS.md` in `ds-poc` (the audit and event log). `prompts/default-stack.md` still describes what each stack expects from Toesighouer. This file is where its own design grows.

## Why it comes first

The SEO, Classic and Standalone API stacks deploy through Toesighouer. Their test apps in `ds-poc` need it for their deploy and rollback steps, so it has to exist before those tests can run end to end. TUI tools and Desktop apps are developed on their own and deployed case by case, so they do not need it.

## What it does

Toesighouer has three jobs on a server:

1. It receives the deploy webhook for the SEO, Classic and Standalone API apps on that server and starts each deploy.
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
| SEO | `seo-forms check --config forms.toml --site public/` in the release folder, switch `current`, restart `seo-forms@<client>` |
| Classic | Link `<release>/.env` to `<root>/.env` (the deploy fails first if that file is missing), install the wheels with hashes, copy the database with `sqlite3 .backup` to `backups/pre-<tag>.sqlite3`, `migrate`, `collectstatic`, switch `current`, restart |
| Standalone API | `NAME backup`, `NAME migrate`, switch `current`, restart. The first deploy has no database, so it skips `backup` and runs `NAME migrate --database-url 'sqlite:<root>/data/NAME.db?mode=rwc'`, which creates it |

### How the webhook is built (decided 26 October 2026, #12)

- The webhook is `POST /hooks/deploy` with `Authorization: Bearer <token>`. It ignores the body and refuses one over 1 KiB. `/v1/` is kept for the audit log.
- Apps live in Toesighouer's SQLite database: name, repo, account, stack, app folder, unit, and the SHA-256 of a random 32-byte deploy token. The webhook compares the hash against every stored hash in constant time.
- A person registers an app as root with `toesighouer app add`. It prints the deploy token once, which becomes the repo's GitHub secret. It also creates `/var/spool/toesighouer/<app>/`, writes the drop-in for `toesighouer-deploy@<app>.service` and the root-owned read-only GitHub token at `/etc/toesighouer/<app>/github-token`, and enables `toesighouer-deploy@<app>.path`. The database row is written as the `toesighouer` account through the hidden `toesighouer store add|remove|list` commands, and `app remove` deletes it the same way. `app add` refuses an `--account` that is not a Linux account name, a `--repo` that is not `owner/name`, a `--unit` that is not a systemd unit name ending in `.service`, and a `--root` that is not an absolute path or that contains whitespace, `%`, `"` or `\`. `app remove` undoes all of it.
- The deploy job is `toesighouer deploy <app>`. It runs as the app's account, reads its settings from the drop-in's environment and reads the GitHub token from its runtime folder. A root `ExecStartPre=+` line in the template unit copies it there from `/etc/toesighouer/<app>/github-token` as mode 0400, owned by the account named in the drop-in's `TOESIGHOUER_ACCOUNT` (systemd's `%u` is always root in a system unit). The drop-in holds no credential line, so the template unit carries the one copy. Each run clears the spool, so overlapping calls collapse into one deploy. A release that is already current is skipped. Release folders are named after the release tag.
- In the deploy unit, two lines run as root: the token copy in `ExecStartPre=+`, and the restart in `ExecStartPost=+`, which runs only when the job left a `switched` marker in its runtime folder. A failed restart fails the unit. The upgrade unit has its own root restart line, with the same rule.
- Agents never run as root on a server. A person runs `install.sh` and `app add` and `app remove`. Upgrades go through `/srv/toesighouer/upgrade/`, which the `toesighouer-admin` group can write: a tarball dropped there, then its checksum, start `toesighouer upgrade` through `toesighouer-upgrade.path`, which waits for the `*.sha256` file. The upgrade backs up, migrates, switches `current` and restarts. A rollback drops an earlier release into the same inbox. Toesighouer never deploys itself through its own webhook.
- Toesighouer releases come from `toesighouer-v<version>` tags. `toesighouer/README.md` is the runbook.
- The end-to-end target is the `Drage-Maas-Holdings/toesig-mock-app` repo on `mock-it-trust`, where Tailscale ends TLS in front of Caddy.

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

1. **Uptime, with no Worker change.** Add each server's Toesighouer `/healthz` address as a monitor in the desktop app. The Worker checks it every minute and pushes to ntfy when it goes down. Each server uses one of the 20 monitors. The Worker checks from Cloudflare, so the address must be public: Caddy's hostname on a real server, or a Funnel path on a tailnet-only machine such as `mock-it-trust`. ntfy.sh's free tier limits pushes by IP address and refuses the Worker's, because Cloudflare's addresses are shared. Getting pushes delivered is #21.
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
9. Call the webhook with a valid token, a wrong token and no token, first with `curl` over the tailnet and then from a GitHub-hosted CI job through Funnel (see "Testing without a public IP"). Confirm the spool file, the 202 and the refusals, and that the deploy job runs as the app's account.
10. Run `toesighouer backup` (`VACUUM INTO`) and copy the file to the `mock-s3` bucket.
11. Restore the backup on a fresh instance, restart the service, and confirm every event and API key is still there.
12. Add the `/healthz` address as a Toesig monitor, stop the service, and confirm the down push arrives.

## Testing without a public IP

`mock-it-trust` has no public IP, so GitHub-hosted CI cannot reach it. Only the webhook call has this problem. The deploy job's download of the release goes out to GitHub and works from a private address.

- **Most tests call the webhook by hand.** Let CI publish the release, then send the same request from `runner` or the laptop over the tailnet: `curl -X POST https://mock-it-trust.tail9f6fa3.ts.net/<webhook path> -H "Authorization: Bearer <deploy token>"`. Everything after the call is the same as a call from GitHub.
- **The full end-to-end test uses Tailscale Funnel, limited to the webhook path.** Funnel puts one port of a tailnet device on the public internet, so the unchanged CI workflow can call `https://mock-it-trust.tail9f6fa3.ts.net/<webhook path>`.
  - Funnel opens a whole port, not a path. Mount only the webhook path on that port: `tailscale funnel --bg --set-path /hooks/deploy http://127.0.0.1:<port>/hooks/deploy`. Tailscale strips the mounted prefix before it proxies, so the target repeats the path; otherwise Toesighouer receives `/` and answers 404. Anything else mounted on the same port goes public with it, so other tailnet-only addresses on the container use another port.
  - Check before the test: `tailscale funnel status` lists only the webhook path, a request from outside the tailnet to any other path gets 404, and a request to the webhook path reaches Toesighouer with the path it expects.
  - Use a test deploy token, never one that a real server keeps.
  - Turn it off after the test with `tailscale funnel reset`.
  - Funnel ends TLS itself, so Caddy sits behind it over plain HTTP. On a real server Caddy ends TLS. This does not change what the webhook test proves.
  - The tailnet policy has to allow Funnel for the container first. `docs/installed-software.md` in the configs repo, "Incus on runner", has the setup.

## Open questions

- Who writes audit events: Toesighouer only (deploys, backups), or the apps on the same server as well, and how an app reaches the log.
- How long the audit log is kept, given that events cannot be deleted.
- How several servers are upgraded at once, and where the list of servers lives. Deferred until there is more than one server.
