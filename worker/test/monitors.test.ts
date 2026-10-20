import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { addMonitor, call, count, json, monitorRow, seedHour } from './helpers';

const ACCENTS = ['blue', 'teal', 'green', 'yellow', 'orange', 'red', 'pink', 'purple', 'slate'];

describe('POST /monitors', () => {
  it('creates a monitor with the defaults and returns 201', async () => {
    const res = await call('POST', '/monitors', { body: { name: 'Blog', url: 'https://blog.test' } });
    expect(res.status).toBe(201);
    const m = await json(res);
    expect(m).toMatchObject({
      name: 'Blog',
      url: 'https://blog.test',
      interval_s: 60,
      tags: [],
      paused: false,
      status: 'pending',
      fail_streak: 0,
      first_fail_at: null,
      last_checked_at: null,
      last_ms: null,
      last_error: null,
    });
    expect(Number.isInteger(m.id)).toBe(true);
    expect(Number.isInteger(m.created_at)).toBe(true);
  });

  it('stores an interval, tags and a trimmed name', async () => {
    const m = await addMonitor({
      name: '  Shop  ',
      url: 'http://shop.test/health?x=1',
      interval_s: 300,
      tags: [{ name: 'prod', colour: 'green' }],
    });
    expect(m).toMatchObject({
      name: 'Shop',
      url: 'http://shop.test/health?x=1',
      interval_s: 300,
      tags: [{ name: 'prod', colour: 'green' }],
    });
    const row = await monitorRow(m.id);
    expect(row).toMatchObject({ name: 'Shop', interval_s: 300, paused: 0, status: 'pending' });
    expect(JSON.parse(row!.tags)).toEqual([{ name: 'prod', colour: 'green' }]);
  });

  it('accepts the smallest and largest interval and every accent colour', async () => {
    await addMonitor({ interval_s: 60 });
    await addMonitor({ interval_s: 86400 });
    await addMonitor({ tags: ACCENTS.map((colour) => ({ name: colour, colour })) });
    expect(await count('monitors')).toBe(3);
  });

  it('gives each monitor its own id', async () => {
    const a = await addMonitor();
    const b = await addMonitor();
    expect(a.id).not.toBe(b.id);
  });
});

// A field and the values that must be refused for it, on POST and on PATCH alike.
const BAD: Record<string, unknown[]> = {
  name: ['', '   ', 'x'.repeat(61), 123, null],
  url: ['ftp://site.test', 'site.test', 'javascript:alert(1)', 'http://', 'https:/site.test', '', 42],
  interval_s: [59, 0, -60, 86401, 60.5, '60', null],
  tags: [
    'prod',
    {},
    ['prod'],
    [{ name: '', colour: 'blue' }],
    [{ name: 'x'.repeat(25), colour: 'blue' }],
    [{ name: 'prod', colour: 'magenta' }],
    [{ name: 'prod' }],
    [{ name: 7, colour: 'blue' }],
  ],
};

describe('validation', () => {
  for (const [field, values] of Object.entries(BAD)) {
    it.each(values.map((v) => [JSON.stringify(v).slice(0, 40), v]))(
      `POST rejects ${field} = %s with 400 naming the field`,
      async (_label, value) => {
        const res = await call('POST', '/monitors', {
          body: { name: 'Site', url: 'https://site.test', [field]: value },
        });
        expect(res.status).toBe(400);
        const body = await json(res);
        expect(body).toMatchObject({ error: 'invalid', field });
        expect(typeof body.message).toBe('string');
        expect(body.message.length).toBeGreaterThan(0);
        expect(await count('monitors')).toBe(0);
      },
    );

    it.each(values.map((v) => [JSON.stringify(v).slice(0, 40), v]))(
      `PATCH rejects ${field} = %s with 400 naming the field`,
      async (_label, value) => {
        const m = await addMonitor({ name: 'Original' });
        const res = await call('PATCH', `/monitors/${m.id}`, { body: { [field]: value } });
        expect(res.status).toBe(400);
        expect(await json(res)).toMatchObject({ error: 'invalid', field });
        expect(await monitorRow(m.id)).toMatchObject({ name: 'Original', url: 'https://site.test', interval_s: 60 });
      },
    );
  }

  it('rejects a POST without a name or a URL', async () => {
    const noName = await call('POST', '/monitors', { body: { url: 'https://site.test' } });
    const noUrl = await call('POST', '/monitors', { body: { name: 'Site' } });
    expect(await json(noName)).toMatchObject({ error: 'invalid', field: 'name' });
    expect(await json(noUrl)).toMatchObject({ error: 'invalid', field: 'url' });
  });

  it('rejects a PATCH with a bad paused value', async () => {
    const m = await addMonitor();
    for (const paused of ['yes', 1, null]) {
      const res = await call('PATCH', `/monitors/${m.id}`, { body: { paused } });
      expect(res.status).toBe(400);
      expect(await json(res)).toMatchObject({ error: 'invalid', field: 'paused' });
    }
  });

  it('rejects a body that is not a JSON object', async () => {
    for (const rawBody of ['not json', '[]', 'null', '"text"']) {
      const res = await call('POST', '/monitors', { rawBody });
      expect(res.status).toBe(400);
      expect(await json(res)).toMatchObject({ error: 'invalid', field: 'body' });
    }
  });

  it('changes nothing in a PATCH that mixes a good field with a bad one', async () => {
    const m = await addMonitor({ name: 'Original' });
    const res = await call('PATCH', `/monitors/${m.id}`, { body: { name: 'Better', interval_s: 5 } });
    expect(res.status).toBe(400);
    expect((await monitorRow(m.id))?.name).toBe('Original');
  });
});

describe('the 20-monitor limit', () => {
  it('refuses a 21st monitor with 409 and saves nothing', async () => {
    for (let i = 0; i < 20; i++) await addMonitor({ name: `Site ${i}` });
    const res = await call('POST', '/monitors', { body: { name: 'One too many', url: 'https://site.test' } });
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual({ error: 'limit', message: 'Toesig is limited to 20 monitors.' });
    expect(await count('monitors')).toBe(20);
  });

  it('allows a new monitor once one is deleted', async () => {
    const first = await addMonitor();
    for (let i = 0; i < 19; i++) await addMonitor();
    await call('DELETE', `/monitors/${first.id}`);
    const res = await call('POST', '/monitors', { body: { name: 'Fits again', url: 'https://site.test' } });
    expect(res.status).toBe(201);
  });
});

describe('GET /monitors and GET /monitors/:id', () => {
  it('lists no monitors with the limit', async () => {
    const res = await call('GET', '/monitors');
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ monitors: [], limit: 20 });
  });

  it('lists every monitor in creation order with its fields', async () => {
    const a = await addMonitor({ name: 'A' });
    const b = await addMonitor({ name: 'B', tags: [{ name: 'prod', colour: 'red' }] });
    const body = await json(await call('GET', '/monitors'));
    expect(body.limit).toBe(20);
    expect(body.monitors.map((m: any) => m.id)).toEqual([a.id, b.id]);
    expect(body.monitors[1]).toMatchObject({ name: 'B', paused: false, tags: [{ name: 'prod', colour: 'red' }] });
  });

  it('returns one monitor', async () => {
    const m = await addMonitor({ name: 'One' });
    const res = await call('GET', `/monitors/${m.id}`);
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ id: m.id, name: 'One', url: 'https://site.test', status: 'pending' });
  });

  it('returns 404 for an unknown id', async () => {
    const res = await call('GET', '/monitors/9999');
    expect(res.status).toBe(404);
    expect(await json(res)).toEqual({ error: 'not_found' });
  });
});

describe('PATCH /monitors/:id', () => {
  it('changes the name, URL, interval and tags', async () => {
    const m = await addMonitor();
    const res = await call('PATCH', `/monitors/${m.id}`, {
      body: { name: 'Renamed', url: 'https://new.test', interval_s: 120, tags: [{ name: 'eu', colour: 'blue' }] },
    });
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({
      id: m.id,
      name: 'Renamed',
      url: 'https://new.test',
      interval_s: 120,
      tags: [{ name: 'eu', colour: 'blue' }],
    });
    expect(await monitorRow(m.id)).toMatchObject({ name: 'Renamed', url: 'https://new.test', interval_s: 120 });
  });

  it('leaves fields it was not given alone', async () => {
    const m = await addMonitor({ name: 'Keep', interval_s: 300, tags: [{ name: 'a', colour: 'teal' }] });
    const updated = await json(await call('PATCH', `/monitors/${m.id}`, { body: { interval_s: 600 } }));
    expect(updated).toMatchObject({ name: 'Keep', url: 'https://site.test', interval_s: 600, tags: [{ name: 'a', colour: 'teal' }] });
  });

  it('returns the monitor for an empty body', async () => {
    const m = await addMonitor();
    const res = await call('PATCH', `/monitors/${m.id}`, { body: {} });
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ id: m.id, name: 'Site' });
  });

  it('pauses without touching the status', async () => {
    const m = await addMonitor();
    await env.DB.prepare("UPDATE monitors SET status = 'up' WHERE id = ?").bind(m.id).run();
    const paused = await json(await call('PATCH', `/monitors/${m.id}`, { body: { paused: true } }));
    expect(paused).toMatchObject({ paused: true, status: 'up' });
    expect((await monitorRow(m.id))?.paused).toBe(1);
  });

  describe('resetting the state', () => {
    async function downMonitor() {
      const m = await addMonitor();
      await env.DB.prepare(
        "UPDATE monitors SET status = 'down', fail_streak = 3, first_fail_at = 1000, last_checked_at = 2000, last_ms = 50, last_error = 'HTTP 503' WHERE id = ?",
      )
        .bind(m.id)
        .run();
      return m;
    }

    it('resuming sets the status to pending and clears the failure streak', async () => {
      const m = await downMonitor();
      await call('PATCH', `/monitors/${m.id}`, { body: { paused: true } });
      const resumed = await json(await call('PATCH', `/monitors/${m.id}`, { body: { paused: false } }));
      expect(resumed).toMatchObject({
        paused: false,
        status: 'pending',
        fail_streak: 0,
        first_fail_at: null,
        last_checked_at: null,
        last_ms: null,
        last_error: null,
      });
    });

    it('changing the URL sets the status to pending and clears the failure streak', async () => {
      const m = await downMonitor();
      const changed = await json(await call('PATCH', `/monitors/${m.id}`, { body: { url: 'https://other.test' } }));
      expect(changed).toMatchObject({ status: 'pending', fail_streak: 0, first_fail_at: null, last_checked_at: null });
    });

    it.each([
      ['the name', { name: 'Renamed' }],
      ['the interval', { interval_s: 120 }],
      ['the tags', { tags: [{ name: 'x', colour: 'red' }] }],
      ['the same URL', { url: 'https://site.test' }],
      ['paused to false on a monitor that is not paused', { paused: false }],
      ['paused to true', { paused: true }],
    ])('changing %s keeps the state', async (_label, patch) => {
      const m = await downMonitor();
      await call('PATCH', `/monitors/${m.id}`, { body: patch });
      expect(await monitorRow(m.id)).toMatchObject({ status: 'down', fail_streak: 3, first_fail_at: 1000, last_checked_at: 2000 });
    });
  });

  it('returns 404 for an unknown id', async () => {
    const res = await call('PATCH', '/monitors/9999', { body: { name: 'Nobody' } });
    expect(res.status).toBe(404);
  });
});

describe('DELETE /monitors/:id', () => {
  it('returns 204 and removes the monitor and its check_hours rows', async () => {
    const gone = await addMonitor({ name: 'Gone' });
    const kept = await addMonitor({ name: 'Kept' });
    await seedHour(gone.id, 3600);
    await seedHour(gone.id, 7200);
    await seedHour(kept.id, 3600);

    const res = await call('DELETE', `/monitors/${gone.id}`);
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
    expect(await monitorRow(gone.id)).toBeNull();
    expect(await count('monitors')).toBe(1);
    const rows = await env.DB.prepare('SELECT monitor_id FROM check_hours').all<{ monitor_id: number }>();
    expect(rows.results).toEqual([{ monitor_id: kept.id }]);
    expect((await call('GET', `/monitors/${gone.id}`)).status).toBe(404);
  });

  it('returns 404 for an unknown id', async () => {
    const res = await call('DELETE', '/monitors/9999');
    expect(res.status).toBe(404);
  });
});
