import { describe, expect, it, vi } from 'vitest';
import { addMonitor, call, runCron, seedCounters, stubFetch } from './helpers';

const MIN = 60_000;
const HOUR = 3600;
const MONDAY_0600 = Date.UTC(2026, 9, 19, 6, 0, 0); // Monday 19 October 2026, 08:00 SAST
const CUR = MONDAY_0600 / 1000;

function pushCalls() {
  const pushes: RequestInit[] = [];
  stubFetch((_url, init) => {
    if (init.method === 'POST') {
      pushes.push(init);
      return new Response('{"status":1}');
    }
    return new Response('page');
  });
  return pushes;
}

/** The form fields of a push, as Pushover receives them. */
const form = (init: RequestInit) => new URLSearchParams(init.body as string);

/** A paused monitor, so the cron run adds no check and the numbers stay as seeded. */
async function pausedMonitor(name: string) {
  const m = await addMonitor({ name, url: `https://${name.toLowerCase().replace(/\W+/g, '')}.test` });
  await call('PATCH', `/monitors/${m.id}`, { body: { paused: true } });
  return m;
}

describe('the weekly summary', () => {
  it('goes out once at Monday 06:00 UTC with one line per monitor and its 7-day uptime', async () => {
    const pushes = pushCalls();
    const a = await pausedMonitor('Blog');
    const b = await pausedMonitor('Shop');
    await seedCounters(a.id, CUR - 3 * 24 * HOUR, { checks: 1000, up: 1000 });
    await seedCounters(a.id, CUR - 2 * 24 * HOUR, { checks: 1000, up: 999 });
    await seedCounters(b.id, CUR - 24 * HOUR, { checks: 100, up: 50 });

    await runCron(MONDAY_0600);

    expect(pushes).toHaveLength(1);
    expect(form(pushes[0]).get('title')).toBe('Weekly uptime');
    expect(form(pushes[0]).get('priority')).toBe('0');
    expect((form(pushes[0]).get('message') ?? '').split('\n')).toEqual(['Blog: 99.95%', 'Shop: 50%']);
  });

  it('counts 168 hour rows: the current hour and the 167 before it', async () => {
    const pushes = pushCalls();
    const m = await pausedMonitor('Blog');
    await seedCounters(m.id, CUR, { checks: 100, up: 100 });
    await seedCounters(m.id, CUR - 167 * HOUR, { checks: 100, up: 50 });
    await seedCounters(m.id, CUR - 168 * HOUR, { checks: 100, up: 0 }); // too old
    await runCron(MONDAY_0600);
    expect(form(pushes[0]).get('message')).toBe('Blog: 75%');
  });

  it('writes "no checks" for a monitor without data and lists paused monitors like the others', async () => {
    const pushes = pushCalls();
    const paused = await pausedMonitor('Old site');
    await seedCounters(paused.id, CUR - 5 * HOUR, { checks: 10, up: 10 });
    await pausedMonitor('Empty');
    await runCron(MONDAY_0600);
    expect((form(pushes[0]).get('message') ?? '').split('\n')).toEqual(['Old site: 100%', 'Empty: no checks']);
  });

  it('includes the check the same run has just made', async () => {
    const pushes = pushCalls();
    await addMonitor({ name: 'Live', url: 'https://live.test' });
    await runCron(MONDAY_0600);
    expect(pushes).toHaveLength(1);
    expect(form(pushes[0]).get('message')).toBe('Live: 100%');
  });

  it('is not sent when there are no monitors', async () => {
    const pushes = pushCalls();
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
    const pushes = pushCalls();
    await pausedMonitor('Blog');
    await runCron(time);
    expect(pushes).toHaveLength(0);
  });

  it('fires on the next Monday too, and a missed run is not made up', async () => {
    const pushes = pushCalls();
    await pausedMonitor('Blog');
    await runCron(MONDAY_0600);
    await runCron(MONDAY_0600 + MIN); // the next minute does not repeat it
    expect(pushes).toHaveLength(1);
    await runCron(MONDAY_0600 + 7 * 86_400_000);
    expect(pushes).toHaveLength(2);
  });


  it('does not fail the run when Pushover is down', async () => {
    stubFetch((_url, init) => {
      if (init.method === 'POST') throw new TypeError('Network connection lost.');
      return new Response('page');
    });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    await addMonitor({ url: 'https://live.test' });
    await expect(runCron(MONDAY_0600)).resolves.toBeUndefined();
    expect(logged).toHaveBeenCalled();
  });

  it('comes in the same run as a down push', async () => {
    const pushes: RequestInit[] = [];
    stubFetch((_url, init) => {
      if (init.method === 'POST') {
        pushes.push(init);
        return new Response('{"status":1}');
      }
      return new Response('x', { status: 503 });
    });
    await addMonitor({ name: 'Shop', url: 'https://shop.test' });
    await runCron(MONDAY_0600 - MIN);
    await runCron(MONDAY_0600);
    const titles = pushes.map((p) => form(p).get('title'));
    expect(titles).toContain('Shop is down');
    expect(titles).toContain('Weekly uptime');
  });
});
