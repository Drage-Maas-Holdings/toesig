import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addMonitor, call, countingDb, json, S0, seedBeats, seedCounters, seedThirtyDays, T0 } from './helpers';

const HOUR = 3600;
const CUR = S0; // the current hour starts at 12:00:00
const NOW = T0 + 30 * 60_000; // 12:30:00 UTC

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
});

const list = async () => json((await call('GET', '/monitors')));
const detail = async (id: number) => json(await call('GET', `/monitors/${id}`));

describe('GET /monitors', () => {
  it('has no figures to show for a monitor without checks', async () => {
    const m = await addMonitor();
    const body = await list();
    expect(body.limit).toBe(20);
    expect(body.monitors[0]).toMatchObject({ id: m.id, uptime_24h: null, beats: [] });
  });

  it('keeps the monitor fields and leaves out the detail figures', async () => {
    await addMonitor({ name: 'Blog' });
    const [monitor] = (await list()).monitors;
    expect(monitor).toMatchObject({ name: 'Blog', status: 'pending', last_ms: null, last_checked_at: null });
    for (const key of ['avg_ms_24h', 'uptime_30d', 'beats_24h']) expect(monitor).not.toHaveProperty(key);
  });

  it('works out the 24-hour uptime from the hour rows, including the hour 24 hours back', async () => {
    const m = await addMonitor();
    await seedCounters(m.id, CUR, { checks: 100, up: 100 });
    await seedCounters(m.id, CUR - 24 * HOUR, { checks: 100, up: 50 });
    await seedCounters(m.id, CUR - 25 * HOUR, { checks: 100, up: 0 }); // too old
    expect((await list()).monitors[0].uptime_24h).toBe(75);
  });

  it('gives uptime as a percentage with two decimals', async () => {
    const m = await addMonitor();
    await seedCounters(m.id, CUR, { checks: 1000, up: 1000 });
    await seedCounters(m.id, CUR - HOUR, { checks: 1000, up: 999 });
    expect((await list()).monitors[0].uptime_24h).toBe(99.95);
  });

  it('shows 0 when every check failed', async () => {
    const m = await addMonitor();
    await seedCounters(m.id, CUR, { checks: 10, up: 0 });
    expect((await list()).monitors[0].uptime_24h).toBe(0);
  });

  it('keeps each monitor’s figures apart', async () => {
    const a = await addMonitor({ name: 'A' });
    const b = await addMonitor({ name: 'B' });
    await seedCounters(a.id, CUR, { checks: 10, up: 10 });
    await seedCounters(b.id, CUR, { checks: 10, up: 5 });
    const body = await list();
    expect(body.monitors.map((m: any) => [m.name, m.uptime_24h])).toEqual([
      ['A', 100],
      ['B', 50],
    ]);
  });

  it('returns the beats of the last 2 hours, oldest first, as {t, ok, ms}', async () => {
    const m = await addMonitor();
    await seedBeats(m.id, CUR - HOUR, [
      [10, 1, 100],
      [70, 0, null, 'Timed out after 10 s'],
    ]);
    await seedBeats(m.id, CUR, [
      [5, 0, 200, 'HTTP 503'],
      [65, 1, 150],
    ]);
    expect((await list()).monitors[0].beats).toEqual([
      { t: CUR - HOUR + 10, ok: true, ms: 100 },
      { t: CUR - HOUR + 70, ok: false, ms: null },
      { t: CUR + 5, ok: false, ms: 200 },
      { t: CUR + 65, ok: true, ms: 150 },
    ]);
  });

  it('cuts the beats at 2 hours before now', async () => {
    const m = await addMonitor();
    // NOW is 12:30, so the cut is 10:30. The 10:00 row holds one beat before it and one after.
    await seedBeats(m.id, CUR - 2 * HOUR, [
      [100, 1, 10],
      [2000, 1, 20],
    ]);
    await seedBeats(m.id, CUR - 3 * HOUR, [[3000, 1, 30]]); // an earlier row is not read
    expect((await list()).monitors[0].beats).toEqual([{ t: CUR - 2 * HOUR + 2000, ok: true, ms: 20 }]);
  });
});

describe('GET /monitors/:id', () => {
  it('has no figures to show for a monitor without checks', async () => {
    const m = await addMonitor();
    expect(await detail(m.id)).toMatchObject({
      id: m.id,
      uptime_24h: null,
      avg_ms_24h: null,
      uptime_30d: null,
      beats: [],
      beats_24h: [],
    });
  });

  it('returns 404 for an unknown id', async () => {
    expect((await call('GET', '/monitors/9999')).status).toBe(404);
  });

  it('adds the 24-hour figures, which match the list', async () => {
    const m = await addMonitor();
    await seedCounters(m.id, CUR, { checks: 100, up: 100 });
    await seedCounters(m.id, CUR - 24 * HOUR, { checks: 100, up: 50 });
    const body = await detail(m.id);
    expect(body.uptime_24h).toBe(75);
    expect(body.uptime_24h).toBe((await list()).monitors[0].uptime_24h);
  });

  it('averages the response time of the checks that got a response', async () => {
    const m = await addMonitor();
    await seedCounters(m.id, CUR, { checks: 3, up: 2, timed: 2, total_ms: 300 }); // one check had no response
    await seedCounters(m.id, CUR - HOUR, { checks: 1, up: 1, timed: 1, total_ms: 100 });
    await seedCounters(m.id, CUR - 25 * HOUR, { checks: 1, up: 1, timed: 1, total_ms: 9000 }); // too old
    expect((await detail(m.id)).avg_ms_24h).toBe(133); // 400 ms over 3 responses
  });

  it('has no average when no check got a response', async () => {
    const m = await addMonitor();
    await seedCounters(m.id, CUR, { checks: 5, up: 0, timed: 0, total_ms: 0 });
    const body = await detail(m.id);
    expect(body.avg_ms_24h).toBeNull();
    expect(body.uptime_24h).toBe(0);
  });

  it('works out the 30-day uptime over 721 hour rows', async () => {
    const m = await addMonitor();
    await seedCounters(m.id, CUR, { checks: 100, up: 50 });
    await seedCounters(m.id, CUR - 720 * HOUR, { checks: 100, up: 100 });
    await seedCounters(m.id, CUR - 721 * HOUR, { checks: 100, up: 0 }); // too old
    const body = await detail(m.id);
    expect(body.uptime_30d).toBe(75);
    expect(body.uptime_24h).toBe(50);
  });

  it('returns the beats of the last 24 hours with their reasons, oldest first', async () => {
    const m = await addMonitor();
    await seedBeats(m.id, CUR - 5 * HOUR, [[30, 1, 90]]);
    await seedBeats(m.id, CUR - HOUR, [[10, 0, null, 'Could not connect: refused']]);
    await seedBeats(m.id, CUR, [
      [5, 0, 200, 'HTTP 503'],
      [65, 1, 150],
    ]);
    expect((await detail(m.id)).beats_24h).toEqual([
      { t: CUR - 5 * HOUR + 30, ok: true, ms: 90, reason: null },
      { t: CUR - HOUR + 10, ok: false, ms: null, reason: 'Could not connect: refused' },
      { t: CUR + 5, ok: false, ms: 200, reason: 'HTTP 503' },
      { t: CUR + 65, ok: true, ms: 150, reason: null },
    ]);
  });

  it('cuts the beats at 24 hours before now and ignores rows 25 hours old', async () => {
    const m = await addMonitor();
    // NOW is 12:30, so the cut is 12:30 the day before. The row 24 hours back holds beats on both sides of it.
    await seedBeats(m.id, CUR - 24 * HOUR, [
      [1000, 1, 10],
      [3000, 1, 30],
    ]);
    await seedBeats(m.id, CUR - 25 * HOUR, [[3500, 1, 99]]);
    expect((await detail(m.id)).beats_24h).toEqual([{ t: CUR - 24 * HOUR + 3000, ok: true, ms: 30, reason: null }]);
  });

  it('also returns the list beats, the last 2 hours', async () => {
    const m = await addMonitor();
    await seedBeats(m.id, CUR - 5 * HOUR, [[30, 1, 90]]);
    await seedBeats(m.id, CUR, [[65, 1, 150]]);
    expect((await detail(m.id)).beats).toEqual([{ t: CUR + 65, ok: true, ms: 150 }]);
  });
});

describe('the D1 read budget', () => {
  it('reads fewer than 1,500 rows for the list plus one detail with 20 monitors and 30 days of rows', async () => {
    const ids: number[] = [];
    for (let i = 0; i < 20; i++) {
      const m = await addMonitor({ name: `Site ${i}`, url: `https://site${i}.test` });
      ids.push(m.id);
      await seedThirtyDays(m.id, CUR);
    }

    const counted = countingDb();
    const listBody = await json(await call('GET', '/monitors', { env: counted.env }));
    const listRows = counted.stats.rowsRead;
    const detailBody = await json(await call('GET', `/monitors/${ids[0]}`, { env: counted.env }));
    const totalRows = counted.stats.rowsRead;

    expect(listBody.monitors).toHaveLength(20);
    expect(listBody.monitors[0].uptime_24h).not.toBeNull();
    expect(detailBody.uptime_30d).not.toBeNull();
    expect(listRows).toBeGreaterThan(20 * 25); // the figures really were read
    expect(totalRows).toBeLessThan(1500);
  });
});
