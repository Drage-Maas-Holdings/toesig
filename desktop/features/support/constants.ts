// The ports and secrets of the test environment that wdio.conf.ts starts. The app
// under test talks to the Worker, and the Worker talks to the sites server.
export const WORKER_PORT = 8788;
export const SITES_PORT = 8789;
export const WORKER_URL = `http://127.0.0.1:${WORKER_PORT}`;
export const SITES_URL = `http://127.0.0.1:${SITES_PORT}`;
export const ADMIN_KEY = 'e2e-key';
