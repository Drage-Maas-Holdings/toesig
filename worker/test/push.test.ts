import { describe, expect, it, vi } from 'vitest';
import { addMonitor, call, hourRows, monitorRow, runCron, stubFetch, T0 } from './helpers';

const PUSHOVER = 'https://pushover.test/1/messages.json';
const TOKEN = 'test-app-token';
const USER = 'test-user-key';
const MIN = 60_000;
const MONDAY_0600 = Date.UTC(2026, 9, 19, 6, 0, 0); // Monday 19 October 2026, 08:00 SAST

type RecordedPush = { url: string; init: RequestInit };

/** Stubs the monitored sites (status by URL, 200 unless set) and Pushover, and records each POST as a push. */
function world(statuses: Record<string, number> = {}) {
  const sites = { ...statuses };
  const pushes: RecordedPush[] = [];
  const pushover = { answer: (): Response | Promise<Response> => new Response('{"status":1}') };
  stubFetch((url, init) => {
    if (init.method === 'POST') {
      pushes.push({ url, init });
      return pushover.answer();
    }
    return new Response('page', { status: sites[url] ?? 200 });
  });
  return { sites, pushes, pushover };
}

/** The form fields of a push, as Pushover receives them. */
const form = (push: RecordedPush) => new URLSearchParams(push.init.body as string);

/** A paused monitor, so a weekly run adds no check and its line keeps its seeded figures. */
async function pausedMonitor(name: string) {
  const m = await addMonitor({ name, url: `https://${name.toLowerCase().replace(/\W+/g, '')}.test` });
  await call('PATCH', `/monitors/${m.id}`, { body: { paused: true } });
  return m;
}

describe('the down push', () => {
  it('goes out after 2 failed checks in a row', async () => {
    const w = world({ 'https://shop.test': 503 });
    await addMonitor({ name: 'Shop', url: 'https://shop.test' });

    await runCron(T0);
    expect(w.pushes).toHaveLength(0);
    await runCron(T0 + MIN);
    expect(w.pushes).toHaveLength(1);

    const [push] = w.pushes;
    expect(push.url).toBe(PUSHOVER);
    expect(push.init.method).toBe('POST');
    const fields = form(push);
    expect(fields.get('token')).toBe(TOKEN);
    expect(fields.get('user')).toBe(USER);
    expect(fields.get('title')).toBe('Shop is down');
    expect(fields.get('priority')).toBe('1');
    const message = fields.get('message') ?? '';
    expect(message).toContain('https://shop.test');
    expect(message).toContain('HTTP 503');
    expect(message).toContain('20 October 2026 14:00'); // the first failure, 12:00 UTC
  });

  it('gives the reason of the latest failure', async () => {
    const w = world({ 'https://shop.test': 500 });
    await addMonitor({ name: 'Shop', url: 'https://shop.test' });
    await runCron(T0);
    w.sites['https://shop.test'] = 502;
    await runCron(T0 + MIN);
    expect(form(w.pushes[0]).get('message')).toContain('HTTP 502');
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
    expect(w.pushes.map((p) => form(p).get('title')).sort()).toEqual(['A is down', 'B is down']);
  });

  it('a long down message is cut with an ellipsis', async () => {
    const longUrl = `https://shop.test/${'a'.repeat(1_100)}`;
    const w = world({ [longUrl]: 503 });
    await addMonitor({ name: 'Shop', url: longUrl });

    await runCron(T0);
    await runCron(T0 + MIN);

    const message = form(w.pushes[0]).get('message') ?? '';
    expect(Array.from(message)).toHaveLength(1_024);
    expect(message.endsWith('…')).toBe(true);
  });
});

describe('the recovery push', () => {
  it('says how long it was down', async () => {
    const w = world({ 'https://shop.test': 503 });
    await addMonitor({ name: 'Shop', url: 'https://shop.test' });
    await runCron(T0);
    await runCron(T0 + MIN);
    w.pushes.length = 0;

    w.sites['https://shop.test'] = 200;
    await runCron(T0 + 3 * MIN);
    expect(w.pushes).toHaveLength(1);
    const fields = form(w.pushes[0]);
    expect(fields.get('title')).toBe('Shop is up');
    expect(fields.get('priority')).toBe('0');
    const message = fields.get('message') ?? '';
    expect(message).toContain('https://shop.test');
    expect(message).toContain('3 min'); // from the first failure at 12:00 to the success at 12:03
  });

  it('writes a long outage in hours and minutes', async () => {
    const w = world({ 'https://shop.test': 503 });
    await addMonitor({ url: 'https://shop.test' });
    await runCron(T0);
    await runCron(T0 + MIN);
    w.pushes.length = 0;
    w.sites['https://shop.test'] = 200;
    await runCron(T0 + 72 * MIN);
    expect(form(w.pushes[0]).get('message')).toContain('1 h 12 min');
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
    expect(w.pushes.map((p) => form(p).get('title'))).toEqual(['Site is down', 'Site is up']);
  });
});

describe('the weekly summary push', () => {
  it('lists each monitor', async () => {
    const w = world();
    await pausedMonitor('Blog');
    await pausedMonitor('Shop');

    await runCron(MONDAY_0600);

    expect(w.pushes).toHaveLength(1);
    const fields = form(w.pushes[0]);
    expect(fields.get('title')).toBe('Weekly uptime');
    expect(fields.get('priority')).toBe('0');
    expect((fields.get('message') ?? '').split('\n')).toEqual(['Blog: no checks', 'Shop: no checks']);
  });

  it('a long weekly summary splits on whole lines', async () => {
    const w = world();
    const names = Array.from({ length: 20 }, (_, i) => `Monitor ${String(i + 1).padStart(2, '0')}`.padEnd(60, 'x'));
    for (const name of names) await pausedMonitor(name);

    await runCron(MONDAY_0600);

    expect(w.pushes.map((p) => form(p).get('title'))).toEqual(['Weekly uptime (1 of 2)', 'Weekly uptime (2 of 2)']);
    const messages = w.pushes.map((p) => form(p).get('message') ?? '');
    for (const message of messages) expect(Array.from(message).length).toBeLessThanOrEqual(1_024);
    expect(messages.join('\n').split('\n')).toEqual(names.map((name) => `${name}: no checks`));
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

describe('when Pushover fails', () => {
  it("a refused push is logged with Pushover's reason and not retried", async () => {
    const w = world({ 'https://shop.test': 503 });
    w.pushover.answer = () =>
      new Response(JSON.stringify({ status: 0, errors: ['user identifier is invalid'] }), { status: 400 });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const m = await addMonitor({ url: 'https://shop.test' });

    await runCron(T0);
    await runCron(T0 + MIN);

    expect(w.pushes).toHaveLength(1);
    expect(logged).toHaveBeenCalledTimes(1);
    const line = String(logged.mock.calls[0][0]);
    expect(line).toContain('400');
    expect(line).toContain('user identifier is invalid');
    expect(await monitorRow(m.id)).toMatchObject({ status: 'down', fail_streak: 2 });
    expect((await hourRows(m.id))[0]).toMatchObject({ checks: 2, up: 0 });
  });

  it("a 429 says the month's Pushover quota is used up", async () => {
    const w = world({ 'https://shop.test': 503 });
    w.pushover.answer = () => new Response(JSON.stringify({ status: 0, errors: ['quota exceeded'] }), { status: 429 });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    await addMonitor({ url: 'https://shop.test' });

    await runCron(T0);
    await runCron(T0 + MIN);

    expect(String(logged.mock.calls[0][0])).toContain("the month's Pushover quota is used up");
    expect(w.pushes).toHaveLength(1);
  });

  it('secrets are scrubbed from a refused push', async () => {
    const w = world({ 'https://shop.test': 503 });
    w.pushover.answer = () =>
      new Response(JSON.stringify({ status: 0, errors: [`token ${TOKEN} for user ${USER} is invalid`] }), {
        status: 400,
      });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    await addMonitor({ url: 'https://shop.test' });

    await runCron(T0);
    await runCron(T0 + MIN);

    const line = String(logged.mock.calls[0][0]);
    expect(line).toContain('400');
    expect(line).toContain('[secret]');
    expect(line).not.toContain(TOKEN);
    expect(line).not.toContain(USER);
  });

  it('secrets are scrubbed from a network error', async () => {
    const w = world({ 'https://shop.test': 503 });
    w.pushover.answer = () => {
      throw new TypeError(`fetch failed for ${TOKEN} as ${USER}`);
    };
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    await addMonitor({ url: 'https://shop.test' });

    await runCron(T0);
    await runCron(T0 + MIN);

    const text = JSON.stringify(logged.mock.calls);
    expect(text).toContain('[secret]');
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain(USER);
  });

  it.each([
    ['answers 500', (w: ReturnType<typeof world>) => (w.pushover.answer = () => new Response('no', { status: 500 }))],
    [
      'cannot be reached',
      (w: ReturnType<typeof world>) =>
        (w.pushover.answer = () => {
          throw new TypeError('Network connection lost.');
        }),
    ],
  ])('still stores the check results and logs the error when Pushover %s', async (_label, breakPushover) => {
    const w = world({ 'https://shop.test': 503 });
    breakPushover(w);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const m = await addMonitor({ url: 'https://shop.test' });

    await runCron(T0);
    await runCron(T0 + MIN);

    expect(w.pushes).toHaveLength(1);
    expect(logged).toHaveBeenCalled();
    expect(await monitorRow(m.id)).toMatchObject({ status: 'down', fail_streak: 2 });
    expect((await hourRows(m.id))[0]).toMatchObject({ checks: 2, up: 0 });
    // A failed push is not retried: the next failed check sends nothing new.
    await runCron(T0 + 2 * MIN);
    expect(w.pushes).toHaveLength(1);
  });

  it('sends the other monitors’ pushes when one fails', async () => {
    const w = world({ 'https://a.test': 503, 'https://b.test': 503 });
    let first = true;
    w.pushover.answer = () => {
      if (first) {
        first = false;
        throw new TypeError('Network connection lost.');
      }
      return new Response('{"status":1}');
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
    expect(form(w.pushes[0]).get('message')).toContain('25 October 2026 23:00');
  });
});
