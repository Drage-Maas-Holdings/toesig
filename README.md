<p align="center">
  <img src="desktop/src-tauri/icons/128x128@2x.png" alt="Toesig logo" width="96" height="96">
</p>

<h1 align="center">Toesig</h1>

<p align="center">An uptime monitor for people who run a few websites and want a push on their phone when one goes down.</p>

## What it does

A Cloudflare Worker runs every minute, checks each web address that is due and sends a Pushover notification when one goes down and when it comes back. A desktop app shows each monitor's uptime and manages the list. Everything runs on the Cloudflare free plan.

- The Worker checks up to 20 HTTP or HTTPS addresses, each at its own interval of 60 seconds to 24 hours.
- A check follows redirects, waits up to 10 seconds and counts a final status of 200 to 299 as up.
- A monitor is down after 2 failed checks in a row, and the recovery push says how long it was down.
- On Mondays at 06:00 UTC the Worker sends a weekly summary with each monitor's uptime over the last 7 days.
- The desktop app shows uptime, heartbeats and response times, and adds, edits, pauses and deletes monitors.
- The app keeps the admin token in the system credential store, and the page never sees it.
- The Worker deletes check results older than 30 days.

## How it fits together

- `worker/` is the Cloudflare Worker in TypeScript. It runs the checks on a cron trigger, serves the admin API and stores everything in one D1 database.
- `desktop/` is the Tauri desktop app with a Svelte front end. One Rust command makes every call to the Worker.
- `toesighouer/` is a separate Rust server for production machines. It takes a deploy webhook from CI, downloads the release from GitHub and deploys it as that app's Linux account. [`TOESIGHOUER.md`](TOESIGHOUER.md) has its design, and [`toesighouer/README.md`](toesighouer/README.md) covers installing it.

## Run it

Requirements:

- Node.js with npm
- The Rust toolchain and the Tauri prerequisites for Linux
- `xvfb-run`, for the end-to-end tests
- A Pushover account, if you want real pushes

Start the Worker locally. `.dev.vars` holds the admin token and the Pushover values, and git ignores it.

```bash
cd worker
npm install
cp .dev.vars.example .dev.vars
npx wrangler d1 migrations apply DB --local
npm run dev
```

In a second terminal, start the desktop app. On first launch it opens Settings. Enter the local address that Wrangler printed and the `ADMIN_API_TOKEN` from `.dev.vars`.

```bash
cd desktop
npm install
npm run tauri dev
```

`npm run desktop:install` builds a release binary and installs it for your user with a launcher entry.

## Tests

```bash
cd worker && npm test                                   # the Worker against a local D1, in the Workers runtime
cd desktop && npm test                                  # the Svelte components in jsdom
cd desktop && cargo test --manifest-path src-tauri/Cargo.toml   # the Rust commands
cd desktop && npm run test:e2e                          # Gherkin scenarios against a local Worker
cd toesighouer && make test                             # the Toesighouer tests
cd toesighouer && make lint                             # cargo fmt and clippy
```

The end-to-end tests need `npm install` in `worker/` first. They start their own Worker and a fake Pushover server, and need no Cloudflare login.

## Built with

- Cloudflare Workers and D1, with Wrangler
- TypeScript and Vitest
- Tauri 2 and Svelte 5, with Tailwind CSS and LayerChart
- WebdriverIO and Cucumber for the end-to-end tests
- Rust, with axum and SQLite through sqlx in Toesighouer
- Pushover for phone notifications
