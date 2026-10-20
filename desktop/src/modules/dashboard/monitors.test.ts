import { describe, expect, it } from 'vitest';
import {
  checkEvery,
  chartPoints,
  chartTicks,
  displayStatus,
  filterMonitors,
  fitCount,
  formatMs,
  formatUptime,
  heartbeatCells,
  statusLabel,
  type DetailBeat,
  type ListMonitor,
} from './monitors';
import { beat, listMonitor } from './fixtures';

const monitor = (overrides: Partial<ListMonitor> = {}) => listMonitor(1, { name: 'Church site', url: 'https://church.example/', ...overrides });

describe('status', () => {
  it('shows paused whatever the stored status is', () => {
    expect(displayStatus(monitor({ paused: true, status: 'up' }))).toBe('paused');
    expect(displayStatus(monitor({ paused: true, status: 'down' }))).toBe('paused');
  });

  it('shows the stored status for a monitor that is not paused', () => {
    expect(displayStatus(monitor({ status: 'up' }))).toBe('up');
    expect(displayStatus(monitor({ status: 'down' }))).toBe('down');
    expect(displayStatus(monitor({ status: 'pending' }))).toBe('pending');
  });

  it('labels each status in words', () => {
    expect(statusLabel).toEqual({ up: 'Up', down: 'Down', paused: 'Paused', pending: 'Pending' });
  });
});

describe('figures', () => {
  it('formats uptime without padding zeros', () => {
    expect(formatUptime(100)).toBe('100%');
    expect(formatUptime(99.95)).toBe('99.95%');
    expect(formatUptime(99.9)).toBe('99.9%');
    expect(formatUptime(0)).toBe('0%');
  });

  it('says "No data" when a figure has none', () => {
    expect(formatUptime(null)).toBe('No data');
    expect(formatMs(null)).toBe('No data');
  });

  it('formats a response time in milliseconds', () => {
    expect(formatMs(271)).toBe('271 ms');
    expect(formatMs(0)).toBe('0 ms');
  });

  it('says how often a monitor is checked', () => {
    expect(checkEvery(60)).toBe('Check every 60 seconds.');
    expect(checkEvery(3600)).toBe('Check every 3600 seconds.');
  });
});

describe('search', () => {
  const monitors = [
    monitor({ id: 1, name: 'Church site', url: 'https://church.example/' }),
    monitor({ id: 2, name: 'Giving', url: 'https://pay.example/donate' }),
    monitor({ id: 3, name: 'Radio', url: 'https://STREAM.example/live' }),
  ];

  it('returns every monitor for an empty search', () => {
    expect(filterMonitors(monitors, '')).toEqual(monitors);
    expect(filterMonitors(monitors, '   ')).toEqual(monitors);
  });

  it('matches the name, ignoring case', () => {
    expect(filterMonitors(monitors, 'CHURCH').map((m) => m.id)).toEqual([1]);
    expect(filterMonitors(monitors, 'giv').map((m) => m.id)).toEqual([2]);
  });

  it('matches the URL, ignoring case', () => {
    expect(filterMonitors(monitors, 'stream').map((m) => m.id)).toEqual([3]);
    expect(filterMonitors(monitors, '/donate').map((m) => m.id)).toEqual([2]);
  });

  it('matches either field, and keeps the order', () => {
    expect(filterMonitors(monitors, 'example').map((m) => m.id)).toEqual([1, 2, 3]);
  });

  it('returns nothing when no name or URL contains the text', () => {
    expect(filterMonitors(monitors, 'zzz')).toEqual([]);
  });
});

describe('heartbeat cells', () => {
  it('shows the newest beat on the right', () => {
    const cells = heartbeatCells([beat(1), beat(2, false, null), beat(3)], 3);
    expect(cells.map((c) => c.kind)).toEqual(['up', 'down', 'up']);
  });

  it('fills the left with grey when there are fewer beats than room', () => {
    const cells = heartbeatCells([beat(1), beat(2, false, null)], 5);
    expect(cells.map((c) => c.kind)).toEqual(['none', 'none', 'none', 'up', 'down']);
  });

  it('keeps only the newest beats when there are more than fit', () => {
    const beats = [beat(1, false, null), beat(2), beat(3), beat(4, false, null)];
    expect(heartbeatCells(beats, 2).map((c) => c.kind)).toEqual(['up', 'down']);
  });

  it('is all grey with no beats, and empty with no room', () => {
    expect(heartbeatCells([], 3).map((c) => c.kind)).toEqual(['none', 'none', 'none']);
    expect(heartbeatCells([beat(1)], 0)).toEqual([]);
  });

  it('labels a beat with its SAST time and the response time or the reason', () => {
    const t = Date.UTC(2026, 9, 20, 12, 5) / 1000;
    const down: DetailBeat = { t, ok: false, ms: null, reason: 'HTTP 503' };
    expect(heartbeatCells([beat(t, true, 271)], 1)[0].label).toBe('20 October 2026 14:05, 271 ms');
    expect(heartbeatCells([down], 1)[0].label).toBe('20 October 2026 14:05, HTTP 503');
    expect(heartbeatCells([beat(t, false, null)], 1)[0].label).toBe('20 October 2026 14:05, failed');
    expect(heartbeatCells([], 1)[0].label).toBe('No check');
  });

  it('says how many bars fit a width', () => {
    expect(fitCount(100, 6, 4)).toBe(10);
    expect(fitCount(105, 6, 4)).toBe(10);
    expect(fitCount(106, 6, 4)).toBe(11);
    expect(fitCount(5, 6, 4)).toBe(0);
    expect(fitCount(0, 6, 4)).toBe(0);
  });
});

describe('chart', () => {
  const HOUR = 3600;
  const now = Date.UTC(2026, 9, 20, 12, 5) / 1000;

  it('plots only the checks that got a response, with the time in milliseconds', () => {
    const beats = [beat(now - 120, true, 100), beat(now - 60, false, null), beat(now, true, 140)];
    expect(chartPoints(beats)).toEqual([
      { t: now - 120, ms: 100 },
      { t: now, ms: 140 },
    ]);
  });

  it('places ticks every 4 hours on the SAST hour, inside the last 24 hours', () => {
    const ticks = chartTicks(now);
    expect(ticks.length).toBe(6);
    for (const tick of ticks) {
      expect(tick).toBeGreaterThan(now - 24 * HOUR);
      expect(tick).toBeLessThanOrEqual(now);
      expect((tick + 2 * HOUR) % (4 * HOUR)).toBe(0);
    }
    expect(ticks).toEqual([...ticks].sort((a, b) => a - b));
  });
});
