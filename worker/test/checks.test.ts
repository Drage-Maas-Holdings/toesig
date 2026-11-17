import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import pkg from '../package.json';
import wranglerConfig from '../wrangler.jsonc?raw';
import { addMonitor, call, countingDb, hourRows, json, monitorRow, runCron, S0, setColumns, stubFetch, T0 } from './helpers';

const ok = () => new Response('ok');
const MIN = 60_000;

/** Seeds a monitor that was last checked `agoS` seconds before T0. */
async function checkedMonitor(agoS: number | null, fields: Record<string, unknown> = {}) {
  const m = await addMonitor(fields);
  if (agoS !== null) await setColumns(m.id, { last_checked_at: S0 - agoS });
  return m;
}

describe('which monitors are checked', () => {
  it('checks a monitor that was never checked', async () => {
    const fetchSpy = stubFetch(ok);
    const m = await addMonitor({ url: 'https://new.test' });
    await runCron(T0);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][0]).toBe('https://new.test');
    expect((await monitorRow(m.id))?.last_checked_at).toBe(S0);
  });

  it('checks a monitor whose interval has passed and skips one whose has not', async () => {
    const fetchSpy = stubFetch(ok);
    await checkedMonitor(60, { name: 'Due', url: 'https://due.test' });
    await checkedMonitor(30, { name: 'Not due', url: 'https://notdue.test' });
    await runCron(T0);
    expect(fetchSpy.mock.calls.map((c) => c[0])).toEqual(['https://due.test']);
  });

  it('uses last_checked_at + interval_s <= now + 5', async () => {
    const fetchSpy = stubFetch(ok);
    await checkedMonitor(295, { interval_s: 300, url: 'https://edge.test' });
    await runCron(T0);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    fetchSpy.mockClear();

    await checkedMonitor(294, { interval_s: 300, url: 'https://early.test' });
    await runCron(T0);
    expect(fetchSpy.mock.calls.map((c) => c[0])).not.toContain('https://early.test');
  });

  it('follows the clock the cron gives it, not the real one', async () => {
    const fetchSpy = stubFetch(ok);
    const m = await addMonitor({ interval_s: 120 });
    await runCron(T0);
    await runCron(T0 + MIN);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    await runCron(T0 + 2 * MIN);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect((await monitorRow(m.id))?.last_checked_at).toBe(S0 + 120);
  });

  it('never checks a paused monitor', async () => {
    const fetchSpy = stubFetch(ok);
    const m = await addMonitor();
    await call('PATCH', `/monitors/${m.id}`, { body: { paused: true } });
    await runCron(T0);
    await runCron(T0 + 10 * MIN);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect((await monitorRow(m.id))?.last_checked_at).toBeNull();
  });

  it('checks every due monitor at once', async () => {
    let started = 0;
    let release!: () => void;
    const everyoneStarted = new Promise<void>((resolve) => (release = resolve));
    stubFetch(async () => {
      if (++started === 3) release();
      await everyoneStarted;
      return ok();
    });
    for (let i = 0; i < 3; i++) await addMonitor({ url: `https://site${i}.test` });
    await runCron(T0);
    expect(started).toBe(3);
  });
});

describe('a check', () => {
  it('sends a GET that follows redirects, with a 10-second timeout and the User-Agent', async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
    const fetchSpy = stubFetch(ok);
    await addMonitor({ url: 'https://site.test/health' });
    await runCron(T0);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe('https://site.test/health');
    expect(init).toMatchObject({ method: 'GET', redirect: 'follow' });
    expect(new Headers(init?.headers).get('User-Agent')).toBe(`toesig-monitor/${pkg.version}`);
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(timeoutSpy).toHaveBeenCalledWith(10_000);
  });

  it.each([200, 201, 204, 299])('counts HTTP %i as up', async (status) => {
    stubFetch(() => new Response(status === 204 ? null : 'body', { status }));
    const m = await addMonitor();
    await runCron(T0);
    expect(await monitorRow(m.id)).toMatchObject({ status: 'up', last_error: null, fail_streak: 0 });
  });

  it.each([301, 400, 404, 500, 503])('stores HTTP %i as a failed check with its reason', async (status) => {
    stubFetch(() => new Response('nope', { status }));
    const m = await addMonitor();
    await runCron(T0);
    expect(await monitorRow(m.id)).toMatchObject({ last_error: `HTTP ${status}`, fail_streak: 1 });
    const [row] = await hourRows(m.id);
    expect(row).toMatchObject({ checks: 1, up: 0, timed: 1 });
    expect(row.beats[0].slice(1, 2)).toEqual([0]);
    expect(row.beats[0][3]).toBe(`HTTP ${status}`);
  });

  it('stores a timeout as a failed check with no response time', async () => {
    const real = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => real(20));
    stubFetch(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal!.addEventListener('abort', () => reject(init.signal!.reason));
        }),
    );
    const m = await addMonitor();
    await runCron(T0);
    expect(await monitorRow(m.id)).toMatchObject({ last_error: 'Timed out after 10 s', last_ms: null, fail_streak: 1 });
    const [row] = await hourRows(m.id);
    expect(row).toMatchObject({ checks: 1, up: 0, timed: 0, total_ms: 0 });
    expect(row.beats).toEqual([[0, 0, null, 'Timed out after 10 s']]);
  });

  it('stores a connection error as a failed check with the message', async () => {
    stubFetch(() => {
      throw new TypeError('Network connection lost.');
    });
    const m = await addMonitor();
    await runCron(T0);
    expect(await monitorRow(m.id)).toMatchObject({ last_error: 'Could not connect: Network connection lost.', last_ms: null });
    const [row] = await hourRows(m.id);
    expect(row).toMatchObject({ up: 0, timed: 0 });
  });

  it('cancels the response body without reading it', async () => {
    let cancelled = false;
    stubFetch(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('lots of page'));
            },
            cancel() {
              cancelled = true;
            },
          }),
        ),
    );
    await addMonitor();
    await runCron(T0);
    expect(cancelled).toBe(true);
  });

  it('measures the response time around the fetch', async () => {
    stubFetch(ok);
    const m = await addMonitor();
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValueOnce(1_000_000).mockReturnValueOnce(1_000_250);
    await runCron(T0);
    now.mockRestore();
    expect((await monitorRow(m.id))?.last_ms).toBe(250);
  });
});

describe('storing results', () => {
  it('writes an up check to the monitor and to its hour row', async () => {
    stubFetch(ok);
    const m = await addMonitor();
    await runCron(T0 + 125_000);
    expect(await monitorRow(m.id)).toMatchObject({
      status: 'up',
      fail_streak: 0,
      first_fail_at: null,
      last_error: null,
      last_checked_at: S0 + 125,
    });
    const rows = await hourRows(m.id);
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(row.hour).toBe(S0); // 12:00:00 is the start of the hour
    expect(row).toMatchObject({ checks: 1, up: 1, timed: 1 });
    expect(row.beats).toHaveLength(1);
    expect(row.beats[0].slice(0, 2)).toEqual([125, 1]);
    expect(row.beats[0][2]).toBe(row.total_ms);
    expect(row.beats[0][2]).toBe((await monitorRow(m.id))?.last_ms);
  });

  it('adds checks in the same hour to one row, in order', async () => {
    const m = await addMonitor();
    stubFetch(ok);
    await runCron(T0);
    stubFetch(() => new Response('down', { status: 503 }));
    await runCron(T0 + MIN);
    stubFetch(ok);
    await runCron(T0 + 2 * MIN);

    const rows = await hourRows(m.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ checks: 3, up: 2, timed: 3 });
    expect(rows[0].beats.map((b) => b.slice(0, 2))).toEqual([
      [0, 1],
      [60, 0],
      [120, 1],
    ]);
    expect(rows[0].beats[1][3]).toBe('HTTP 503');
    expect(rows[0].total_ms).toBe(rows[0].beats.reduce((sum, b) => sum + b[2], 0));
  });

  it('starts a new row for a check in a new hour', async () => {
    stubFetch(ok);
    const m = await addMonitor();
    await runCron(T0 + 59 * MIN);
    await runCron(T0 + 60 * MIN);
    const rows = await hourRows(m.id);
    expect(rows.map((r) => [r.hour, r.checks])).toEqual([
      [S0, 1],
      [S0 + 3600, 1],
    ]);
    expect(rows[0].beats[0][0]).toBe(59 * 60);
    expect(rows[1].beats[0][0]).toBe(0);
  });

  it('keeps each monitor in its own row', async () => {
    stubFetch(ok);
    const a = await addMonitor({ url: 'https://a.test' });
    const b = await addMonitor({ url: 'https://b.test' });
    await runCron(T0);
    expect((await hourRows()).map((r) => [r.monitor_id, r.checks])).toEqual([
      [a.id, 1],
      [b.id, 1],
    ]);
  });

  it('exposes the stored state through the API', async () => {
    stubFetch(ok);
    const m = await addMonitor();
    await runCron(T0);
    const body = await json(await call('GET', `/monitors/${m.id}`));
    expect(body).toMatchObject({ status: 'up', last_checked_at: S0, last_error: null });
  });
});

describe('a monitor changed while its check runs', () => {
  /** Serves the monitored site by running `during` first, as the admin API would meanwhile. Push calls are recorded. */
  function slowSite(during: () => Promise<unknown>, respond: () => Response) {
    const pushes: string[] = [];
    stubFetch(async (url) => {
      if (url === env.PUSHOVER_API_URL) {
        pushes.push(url);
        return new Response('ok');
      }
      await during();
      return respond();
    });
    return pushes;
  }
  const fails = () => new Response('x', { status: 503 });

  it('leaves no check_hours row for a monitor deleted meanwhile', async () => {
    const m = await addMonitor();
    slowSite(() => call('DELETE', `/monitors/${m.id}`), ok);
    await runCron(T0);
    expect(await monitorRow(m.id)).toBeNull();
    expect(await hourRows(m.id)).toEqual([]);
  });

  it('adds no beat and sends no push for a monitor paused meanwhile', async () => {
    const m = await addMonitor();
    await setColumns(m.id, { fail_streak: 1, first_fail_at: S0 - 60 });
    const pushes = slowSite(() => call('PATCH', `/monitors/${m.id}`, { body: { paused: true } }), fails);
    await runCron(T0);
    expect(pushes).toEqual([]);
    expect(await hourRows(m.id)).toEqual([]);
    const detail = await json(await call('GET', `/monitors/${m.id}`));
    expect(detail.beats_24h).toEqual([]);
    expect(await monitorRow(m.id)).toMatchObject({ paused: 1, status: 'pending', fail_streak: 1 });
  });

  it('keeps pending and a zero streak for a monitor whose URL changed meanwhile', async () => {
    const m = await addMonitor({ url: 'https://old.test' });
    slowSite(() => call('PATCH', `/monitors/${m.id}`, { body: { url: 'https://new.test' } }), fails);
    await runCron(T0);
    expect(await monitorRow(m.id)).toMatchObject({ url: 'https://new.test', status: 'pending', fail_streak: 0, first_fail_at: null });
    expect(await hourRows(m.id)).toEqual([]);
    const detail = await json(await call('GET', `/monitors/${m.id}`));
    expect(detail).toMatchObject({ status: 'pending' });
    expect(detail.beats_24h).toEqual([]);
  });
});

describe('the state of a monitor over several runs', () => {
  it('goes down on the second failure in a row and stays down', async () => {
    const m = await addMonitor();
    stubFetch(() => new Response('x', { status: 500 }));
    await runCron(T0);
    expect(await monitorRow(m.id)).toMatchObject({ status: 'pending', fail_streak: 1, first_fail_at: S0 });
    await runCron(T0 + MIN);
    expect(await monitorRow(m.id)).toMatchObject({ status: 'down', fail_streak: 2, first_fail_at: S0 });
    await runCron(T0 + 2 * MIN);
    expect(await monitorRow(m.id)).toMatchObject({ status: 'down', fail_streak: 3, first_fail_at: S0 });
  });

  it('recovers on the first success', async () => {
    const m = await addMonitor();
    stubFetch(() => new Response('x', { status: 500 }));
    await runCron(T0);
    await runCron(T0 + MIN);
    stubFetch(ok);
    await runCron(T0 + 2 * MIN);
    expect(await monitorRow(m.id)).toMatchObject({ status: 'up', fail_streak: 0, first_fail_at: null, last_error: null });
  });

  it('does not go down after one failure followed by a success', async () => {
    const m = await addMonitor();
    stubFetch(() => new Response('x', { status: 500 }));
    await runCron(T0);
    stubFetch(ok);
    await runCron(T0 + MIN);
    expect(await monitorRow(m.id)).toMatchObject({ status: 'up', fail_streak: 0 });
  });
});

describe('deleting old results', () => {
  const day = 86_400;
  const midnight = Date.UTC(2026, 9, 21, 0, 0, 0); // 21 October 2026, 00:00 UTC
  const mS = midnight / 1000;

  async function seedHours(monitorId: number, hours: number[]) {
    for (const hour of hours) {
      await env.DB.prepare('INSERT INTO check_hours (monitor_id, hour, checks, up, timed, total_ms) VALUES (?, ?, 1, 1, 1, 10)')
        .bind(monitorId, hour)
        .run();
    }
  }

  it('deletes rows whose hour ended more than 30 days ago and keeps newer ones, at 00:00 UTC', async () => {
    stubFetch(ok);
    const m = await addMonitor();
    const old = mS - 31 * day;
    const justOver = mS - 30 * day - 7200; // ended 30 days and 1 hour ago
    const edge = mS - 30 * day - 3600; // ended exactly 30 days ago
    const recent = mS - 29 * day;
    await seedHours(m.id, [old, justOver, edge, recent]);

    await runCron(midnight);
    const hours = (await hourRows(m.id)).map((r) => r.hour);
    expect(hours).toContain(edge);
    expect(hours).toContain(recent);
    expect(hours).not.toContain(old);
    expect(hours).not.toContain(justOver);
  });

  it.each([
    ['00:01 UTC', Date.UTC(2026, 9, 21, 0, 1, 0)],
    ['12:00 UTC', Date.UTC(2026, 9, 21, 12, 0, 0)],
    ['23:59 UTC', Date.UTC(2026, 9, 21, 23, 59, 0)],
  ])('keeps old rows in the %s run', async (_label, time) => {
    stubFetch(ok);
    const m = await addMonitor();
    const old = mS - 31 * day;
    await seedHours(m.id, [old]);
    await runCron(time);
    expect((await hourRows(m.id)).map((r) => r.hour)).toContain(old);
  });

  it('deletes at 00:00 even when no monitor is due', async () => {
    const m = await addMonitor();
    await setColumns(m.id, { paused: 1 });
    await seedHours(m.id, [mS - 40 * day]);
    await runCron(midnight);
    expect(await hourRows(m.id)).toHaveLength(0);
  });
});

describe('budgets', () => {
  it('writes at most 40 D1 rows for 20 monitors in one run, on a new hour and on an existing one', async () => {
    stubFetch(ok);
    for (let i = 0; i < 20; i++) await addMonitor({ name: `Site ${i}`, url: `https://site${i}.test` });

    const first = countingDb();
    await runCron(T0, first.env);
    expect(first.stats.rowsWritten).toBeGreaterThan(0);
    expect(first.stats.rowsWritten).toBeLessThanOrEqual(40);

    const second = countingDb();
    await runCron(T0 + MIN, second.env);
    expect(second.stats.rowsWritten).toBeGreaterThan(0);
    expect(second.stats.rowsWritten).toBeLessThanOrEqual(40);
  });

  it('has exactly one cron trigger', () => {
    const config = JSON.parse(wranglerConfig.replace(/^\s*\/\/.*$/gm, ''));
    expect(config.triggers.crons).toEqual(['* * * * *']);
  });
});
