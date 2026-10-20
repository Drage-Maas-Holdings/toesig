import { ADMIN_KEY, SITES_URL, WORKER_URL } from './constants';

// What the scenarios do to the local Worker and the test sites, the way a person or the cron
// would. The app under test is never driven from here.

async function workerCall<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${WORKER_URL}${path}`, {
    method,
    headers: { Authorization: `Bearer ${ADMIN_KEY}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${method} ${path} answered ${response.status}: ${await response.text()}`);
  return response.status === 204 ? (undefined as T) : ((await response.json()) as T);
}

export async function deleteAllMonitors() {
  const { monitors } = await workerCall<{ monitors: { id: number }[] }>('GET', '/monitors');
  for (const { id } of monitors) await workerCall('DELETE', `/monitors/${id}`);
}

// The path a monitor's test site answers on, such as /site/church-site for "Church site".
export const sitePath = (name: string) => `/site/${name.toLowerCase().replace(/\s+/g, '-')}`;
export const siteUrl = (name: string) => `${SITES_URL}${sitePath(name)}`;

export async function addMonitor(name: string, overrides: Record<string, unknown> = {}) {
  return workerCall<{ id: number }>('POST', '/monitors', { name, url: siteUrl(name), ...overrides });
}

export async function setSiteStatus(name: string, status: number) {
  await fetch(`${SITES_URL}/control/status?path=${encodeURIComponent(sitePath(name))}&status=${status}`, { method: 'POST' });
}

export async function resetSites() {
  await fetch(`${SITES_URL}/control/reset`, { method: 'POST' });
}

// The Worker works out which monitors are due from the time the cron event carries, so each run
// is a minute after the last, starting half an hour ago. Every check then falls in the past and
// inside the windows the dashboard reads.
const MINUTE_MS = 60_000;
let clock = Date.now() - 30 * MINUTE_MS;

// Runs the Worker's cron once, as the next minute.
export async function runCron() {
  clock += MINUTE_MS;
  const response = await fetch(`${WORKER_URL}/cdn-cgi/local/scheduled?cron=*+*+*+*+*&time=${clock}`);
  if (!response.ok) throw new Error(`The scheduled run answered ${response.status}`);
}

export async function countMonitors(): Promise<number> {
  const { monitors } = await workerCall<{ monitors: unknown[] }>('GET', '/monitors');
  return monitors.length;
}
