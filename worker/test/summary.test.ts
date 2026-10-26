import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { addMonitor, call, runCron, seedCounters, stubFetch } from './helpers';

const NTFY = env.NTFY_URL;
const MIN = 60_000;
const HOUR = 3600;
const MONDAY_0600 = Date.UTC(2026, 9, 19, 6, 0, 0); // Monday 19 October 2026, 08:00 SAST
const CUR = MONDAY_0600 / 1000;

function ntfyCalls() {
  const pushes: RequestInit[] = [];
  stubFetch((url, init) => {
    if (url === NTFY) {
      pushes.push(init);
      return new Response('ok');
    }
    return new Response('page');
  });
  return pushes;
}

const header = (init: RequestInit, name: string) => new Headers(init.headers).get(name);

/** A paused monitor, so the cron run adds no check and the numbers stay as seeded. */
async function pausedMonitor(name: string) {
  const m = await addMonitor({ name, url: `https://${name.toLowerCase().replace(/\W+/g, '')}.test` });
  await call('PATCH', `/monitors/${m.id}`, { body: { paused: true } });
  return m;
}

describe('the weekly summary', () => {
  it('goes out once at Monday 06:00 UTC with one line per monitor and its 7-day uptime', async () => {
    const pushes = ntfyCalls();
    const a = await pausedMonitor('Blog');
    const b = await pausedMonitor('Shop');
    await seedCounters(a.id, CUR - 3 * 24 * HOUR, { checks: 1000, up: 1000 });
    await seedCounters(a.id, CUR - 2 * 24 * HOUR, { checks: 1000, up: 999 });
    await seedCounters(b.id, CUR - 24 * HOUR, { checks: 100, up: 50 });

    await runCron(MONDAY_0600);

    expect(pushes).toHaveLength(1);
    expect(header(pushes[0], 'Title')).toBe('Weekly uptime');
    expect(header(pushes[0], 'Priority')).toBe('default');
    expect(header(pushes[0], 'Tags')).toBeTruthy();
    expect((pushes[0].body as string).split('\n')).toEqual(['Blog: 99.95%', 'Shop: 50%']);
  });

  it('counts 168 hour rows: the current hour and the 167 before it', async () => {
    const pushes = ntfyCalls();
    const m = await pausedMonitor('Blog');
    await seedCounters(m.id, CUR, { checks: 100, up: 100 });
    await seedCounters(m.id, CUR - 167 * HOUR, { checks: 100, up: 50 });
    await seedCounters(m.id, CUR - 168 * HOUR, { checks: 100, up: 0 }); // too old
    await runCron(MONDAY_0600);
    expect(pushes[0].body).toBe('Blog: 75%');
  });

  it('writes "no checks" for a monitor without data and lists paused monitors like the others', async () => {
    const pushes = ntfyCalls();
    const paused = await pausedMonitor('Old site');
    await seedCounters(paused.id, CUR - 5 * HOUR, { checks: 10, up: 10 });
    await pausedMonitor('Empty');
    await runCron(MONDAY_0600);
    expect((pushes[0].body as string).split('\n')).toEqual(['Old site: 100%', 'Empty: no checks']);
  });

  it('includes the check the same run has just made', async () => {
    const pushes = ntfyCalls();
    await addMonitor({ name: 'Live', url: 'https://live.test' });
    await runCron(MONDAY_0600);
    expect(pushes).toHaveLength(1);
    expect(pushes[0].body).toBe('Live: 100%');
  });

  it('is not sent when there are no monitors', async () => {
    const pushes = ntfyCalls();
    await runCron(MONDAY_0600);
    expect(pushes).toHaveLength(0);
  });

  it.each([
    ['Monday 05:59 UTC', Date.UTC(2026, 9, 19, 5, 59, 0)],
    ['Monday 06:01 UTC', Date.UTC(2026, 9, 19, 6, 1, 0)],
    ['Monday 08:00 UTC', Date.UTC(2026, 9, 19, 8, 0, 0)],
    ['Monday 00:00 UTC', Date.UTC(2026, 9, 19, 0, 0, 0)],
    ['Tuesday 06:00 UTC', Date.UTC(2026, 9, 20, 6, 0, 0)],
    ['Sunday 06:00 UTC', Date.UTC(2026, 9, 18, 6, 0, 0)],
  ])('is not sent at %s', async (_label, time) => {
    const pushes = ntfyCalls();
    await pausedMonitor('Blog');
    await runCron(time);
    expect(pushes).toHaveLength(0);
  });

  it('fires on the next Monday too, and a missed run is not made up', async () => {
    const pushes = ntfyCalls();
    await pausedMonitor('Blog');
    await runCron(MONDAY_0600);
    await runCron(MONDAY_0600 + MIN); // the next minute does not repeat it
    expect(pushes).toHaveLength(1);
    await runCron(MONDAY_0600 + 7 * 86_400_000);
    expect(pushes).toHaveLength(2);
  });

  it('sends NTFY_TOKEN as a Bearer token when it is set', async () => {
    const pushes = ntfyCalls();
    await pausedMonitor('Blog');
    await runCron(MONDAY_0600, { ...env, NTFY_TOKEN: 'tk_secret' } as Cloudflare.Env);
    expect(header(pushes[0], 'Authorization')).toBe('Bearer tk_secret');
  });

  it('does not fail the run when ntfy is down', async () => {
    stubFetch((url) => {
      if (url === NTFY) throw new TypeError('Network connection lost.');
      return new Response('page');
    });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    await addMonitor({ url: 'https://live.test' });
    await expect(runCron(MONDAY_0600)).resolves.toBeUndefined();
    expect(logged).toHaveBeenCalled();
  });

  it('comes in the same run as a down push', async () => {
    const pushes: RequestInit[] = [];
    stubFetch((url, init) => {
      if (url === NTFY) {
        pushes.push(init);
        return new Response('ok');
      }
      return new Response('x', { status: 503 });
    });
    await addMonitor({ name: 'Shop', url: 'https://shop.test' });
    await runCron(MONDAY_0600 - MIN);
    await runCron(MONDAY_0600);
    const titles = pushes.map((p) => header(p, 'Title'));
    expect(titles).toContain('Shop is down');
    expect(titles).toContain('Weekly uptime');
  });
});
