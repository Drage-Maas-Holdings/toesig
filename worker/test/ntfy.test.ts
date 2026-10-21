import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { addMonitor, call, hourRows, monitorRow, runCron, stubFetch, T0 } from './helpers';

const NTFY = env.NTFY_URL;
const MIN = 60_000;

/** Stubs the monitored sites (status by URL, 200 unless set) and ntfy, and records the pushes. */
function world(statuses: Record<string, number> = {}) {
  const sites = { ...statuses };
  const pushes: RequestInit[] = [];
  const ntfy = { answer: (): Response | Promise<Response> => new Response('ok') };
  stubFetch((url, init) => {
    if (url === NTFY) {
      pushes.push(init);
      return ntfy.answer();
    }
    return new Response('page', { status: sites[url] ?? 200 });
  });
  return { sites, pushes, ntfy };
}

const header = (init: RequestInit, name: string) => new Headers(init.headers).get(name);

describe('the down push', () => {
  it('goes out after 2 failed checks in a row, with the name, URL, reason and first failure in SAST', async () => {
    const w = world({ 'https://shop.test': 503 });
    await addMonitor({ name: 'Shop', url: 'https://shop.test' });

    await runCron(T0);
    expect(w.pushes).toHaveLength(0);
    await runCron(T0 + MIN);
    expect(w.pushes).toHaveLength(1);

    const [push] = w.pushes;
    expect(push.method).toBe('POST');
    expect(typeof push.body).toBe('string');
    expect(header(push, 'Title')).toBe('Shop is down');
    expect(header(push, 'Priority')).toBe('high');
    expect(header(push, 'Tags')).toBeTruthy();
    expect(push.body).toContain('https://shop.test');
    expect(push.body).toContain('HTTP 503');
    expect(push.body).toContain('20 October 2026 14:00'); // the first failure, 12:00 UTC
  });

  it('gives the reason of the latest failure', async () => {
    const w = world({ 'https://shop.test': 500 });
    await addMonitor({ name: 'Shop', url: 'https://shop.test' });
    await runCron(T0);
    w.sites['https://shop.test'] = 502;
    await runCron(T0 + MIN);
    expect(w.pushes[0].body).toContain('HTTP 502');
  });

  it('is not repeated while the monitor stays down', async () => {
    const w = world({ 'https://shop.test': 503 });
    await addMonitor({ url: 'https://shop.test' });
    for (let i = 0; i < 6; i++) await runCron(T0 + i * MIN);
    expect(w.pushes).toHaveLength(1);
  });

  it('is sent for each monitor that goes down', async () => {
    const w = world({ 'https://a.test': 503, 'https://b.test': 503 });
    await addMonitor({ name: 'A', url: 'https://a.test' });
    await addMonitor({ name: 'B', url: 'https://b.test' });
    await addMonitor({ name: 'C', url: 'https://c.test' });
    await runCron(T0);
    await runCron(T0 + MIN);
    expect(w.pushes.map((p) => header(p, 'Title')).sort()).toEqual(['A is down', 'B is down']);
  });
});

describe('the recovery push', () => {
  it('goes out on the first success after a down and says how long it was down', async () => {
    const w = world({ 'https://shop.test': 503 });
    await addMonitor({ name: 'Shop', url: 'https://shop.test' });
    await runCron(T0);
    await runCron(T0 + MIN);
    w.pushes.length = 0;

    w.sites['https://shop.test'] = 200;
    await runCron(T0 + 3 * MIN);
    expect(w.pushes).toHaveLength(1);
    const [push] = w.pushes;
    expect(header(push, 'Title')).toBe('Shop is up');
    expect(header(push, 'Priority')).toBe('default');
    expect(header(push, 'Tags')).toBeTruthy();
    expect(push.body).toContain('https://shop.test');
    expect(push.body).toContain('3 min'); // from the first failure at 12:00 to the success at 12:03
  });

  it('writes a long outage in hours and minutes', async () => {
    const w = world({ 'https://shop.test': 503 });
    await addMonitor({ url: 'https://shop.test' });
    await runCron(T0);
    await runCron(T0 + MIN);
    w.pushes.length = 0;
    w.sites['https://shop.test'] = 200;
    await runCron(T0 + 72 * MIN);
    expect(w.pushes[0].body).toContain('1 h 12 min');
  });

  it('is sent once, not on the checks after it', async () => {
    const w = world({ 'https://shop.test': 503 });
    await addMonitor({ url: 'https://shop.test' });
    await runCron(T0);
    await runCron(T0 + MIN);
    w.sites['https://shop.test'] = 200;
    await runCron(T0 + 2 * MIN);
    await runCron(T0 + 3 * MIN);
    await runCron(T0 + 4 * MIN);
    expect(w.pushes.map((p) => header(p, 'Title'))).toEqual(['Site is down', 'Site is up']);
  });
});

describe('when no push is due', () => {
  it('sends none for a single failure followed by a success', async () => {
    const w = world({ 'https://shop.test': 503 });
    await addMonitor({ url: 'https://shop.test' });
    await runCron(T0);
    w.sites['https://shop.test'] = 200;
    await runCron(T0 + MIN);
    await runCron(T0 + 2 * MIN);
    expect(w.pushes).toHaveLength(0);
  });

  it('sends none for a monitor that stays up', async () => {
    const w = world();
    await addMonitor();
    for (let i = 0; i < 4; i++) await runCron(T0 + i * MIN);
    expect(w.pushes).toHaveLength(0);
  });

  it('sends none for a paused monitor, even one that was down', async () => {
    const w = world({ 'https://shop.test': 503 });
    const m = await addMonitor({ url: 'https://shop.test' });
    await runCron(T0);
    await runCron(T0 + MIN);
    w.pushes.length = 0;

    await call('PATCH', `/monitors/${m.id}`, { body: { paused: true } });
    w.sites['https://shop.test'] = 200;
    for (let i = 2; i < 6; i++) await runCron(T0 + i * MIN);
    expect(w.pushes).toHaveLength(0);
  });
});

describe('where the pushes go', () => {
  it('sends the Authorization header only when NTFY_TOKEN is set', async () => {
    const w = world({ 'https://shop.test': 503 });
    await addMonitor({ url: 'https://shop.test' });
    await runCron(T0);
    await runCron(T0 + MIN);
    expect(header(w.pushes[0], 'Authorization')).toBeNull();

    w.pushes.length = 0;
    const protectedEnv = { ...env, NTFY_TOKEN: 'tk_secret' } as Cloudflare.Env;
    w.sites['https://shop.test'] = 200;
    await runCron(T0 + 2 * MIN, protectedEnv); // recovery
    expect(header(w.pushes[0], 'Authorization')).toBe('Bearer tk_secret');
  });

  it('encodes a title with non-ASCII characters so the header is valid', async () => {
    const w = world({ 'https://cafe.test': 503 });
    await addMonitor({ name: 'Café ☕', url: 'https://cafe.test' });
    await runCron(T0);
    await runCron(T0 + MIN);
    const title = header(w.pushes[0], 'Title')!;
    expect(title).toMatch(/^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/);
    const decoded = new TextDecoder().decode(Uint8Array.from(atob(title.slice(10, -2)), (c) => c.charCodeAt(0)));
    expect(decoded).toBe('Café ☕ is down');
  });
});

describe('when ntfy fails', () => {
  it.each([
    ['answers 500', (w: ReturnType<typeof world>) => (w.ntfy.answer = () => new Response('no', { status: 500 }))],
    [
      'cannot be reached',
      (w: ReturnType<typeof world>) =>
        (w.ntfy.answer = () => {
          throw new TypeError('Network connection lost.');
        }),
    ],
  ])('still stores the check results and logs the error when ntfy %s', async (_label, breakNtfy) => {
    const w = world({ 'https://shop.test': 503 });
    breakNtfy(w);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const m = await addMonitor({ url: 'https://shop.test' });

    await runCron(T0);
    await runCron(T0 + MIN);

    expect(w.pushes).toHaveLength(1);
    expect(logged).toHaveBeenCalled();
    expect(await monitorRow(m.id)).toMatchObject({ status: 'down', fail_streak: 2 });
    expect((await hourRows(m.id))[0]).toMatchObject({ checks: 2, up: 0 });
    // ntfy is not retried: the next failed check sends nothing new.
    await runCron(T0 + 2 * MIN);
    expect(w.pushes).toHaveLength(1);
  });

  it('replaces NTFY_URL and NTFY_TOKEN with [secret] in the logged network error', async () => {
    const w = world({ 'https://shop.test': 503 });
    w.ntfy.answer = () => {
      throw new TypeError(`fetch failed for ${NTFY} with token tk_secret`);
    };
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const protectedEnv = { ...env, NTFY_TOKEN: 'tk_secret' } as Cloudflare.Env;
    await addMonitor({ url: 'https://shop.test' });
    await runCron(T0, protectedEnv);
    await runCron(T0 + MIN, protectedEnv);

    const text = JSON.stringify(logged.mock.calls);
    expect(w.pushes).toHaveLength(1);
    expect(text).not.toContain(NTFY);
    expect(text).not.toContain('tk_secret');
    expect(text).toContain('[secret]');
  });

  it('sends the other monitors’ pushes when one fails', async () => {
    const w = world({ 'https://a.test': 503, 'https://b.test': 503 });
    let first = true;
    w.ntfy.answer = () => {
      if (first) {
        first = false;
        throw new TypeError('Network connection lost.');
      }
      return new Response('ok');
    };
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await addMonitor({ name: 'A', url: 'https://a.test' });
    await addMonitor({ name: 'B', url: 'https://b.test' });
    await runCron(T0);
    await runCron(T0 + MIN);
    expect(w.pushes).toHaveLength(2);
  });
});

describe('the clock', () => {
  it('uses the first failure time from the cron, not the real clock', async () => {
    const w = world({ 'https://shop.test': 503 });
    await addMonitor({ url: 'https://shop.test' });
    const later = T0 + 5 * 86_400_000 + 9 * 3_600_000; // 25 October 2026, 21:00 UTC
    await runCron(later);
    await runCron(later + MIN);
    expect(w.pushes[0].body).toContain('25 October 2026 23:00');
  });
});
