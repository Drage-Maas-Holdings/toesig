import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, beforeAll, beforeEach, vi } from 'vitest';

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

beforeEach(async () => {
  await env.DB.batch([env.DB.prepare('DELETE FROM check_hours'), env.DB.prepare('DELETE FROM monitors')]);
});

afterEach(() => {
  vi.restoreAllMocks();
});
