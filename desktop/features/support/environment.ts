import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Server } from 'node:http';
import { ADMIN_KEY, SITES_PORT, WORKER_PORT, WORKER_URL } from './constants';
import { startSites } from './sites';

// The Worker lives in ../worker, next to this app. The tests start it with the wrangler that
// worker/ installed, so they run the version the Worker is built with.
const WORKER_DIR = resolve(import.meta.dirname, '../../../worker');
const WRANGLER = join(WORKER_DIR, 'node_modules', '.bin', 'wrangler');

let sites: Server | undefined;
let worker: ChildProcess | undefined;

async function waitForHealth(timeout = 60_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try {
      if ((await fetch(`${WORKER_URL}/health`)).ok) return;
    } catch {
      // Not up yet.
    }
    if (worker?.exitCode !== null && worker?.exitCode !== undefined) {
      throw new Error(`wrangler dev exited with code ${worker.exitCode} before the Worker was up`);
    }
    await new Promise((done) => setTimeout(done, 250));
  }
  throw new Error(`The Worker did not answer ${WORKER_URL}/health within ${timeout / 1000} s`);
}

// Starts what the scenarios talk to: the sites server and a local Worker with a
// fresh D1. `dir` is a temporary folder that holds the Worker's database.
export async function startTestEnvironment(dir: string) {
  // Without this check, `npx` would fetch whatever wrangler is current and the tests would run on it.
  if (!existsSync(WRANGLER)) {
    throw new Error(`${WRANGLER} is missing. Run npm ci in worker/ before the end-to-end tests.`);
  }
  sites = await startSites();

  const persist = join(dir, 'worker');
  const env = { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' };

  execFileSync(WRANGLER, ['d1', 'migrations', 'apply', 'DB', '--local', '--persist-to', persist], {
    cwd: WORKER_DIR,
    env,
    stdio: 'ignore',
  });

  worker = spawn(
    WRANGLER,
    [
      'dev',
      '--port',
      String(WORKER_PORT),
      '--persist-to',
      persist,
      '--var',
      `ADMIN_API_TOKEN:${ADMIN_KEY}`,
      '--var',
      `PUSHOVER_API_URL:http://127.0.0.1:${SITES_PORT}/pushover`,
      '--var',
      'PUSHOVER_TOKEN:e2e-token',
      '--var',
      'PUSHOVER_USER:e2e-user',
    ],
    // Its own process group, so stopping it also stops workerd.
    { cwd: WORKER_DIR, env, stdio: 'ignore', detached: true },
  );
  await waitForHealth();
}

export async function stopTestEnvironment() {
  if (worker?.pid) {
    try {
      process.kill(-worker.pid);
    } catch {
      // Already gone.
    }
  }
  worker = undefined;
  await new Promise<void>((done) => (sites ? sites.close(() => done()) : done()));
  sites = undefined;
}
