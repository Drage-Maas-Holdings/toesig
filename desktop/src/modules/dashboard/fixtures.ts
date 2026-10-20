import type { Beat, DetailBeat, DetailMonitor, ListMonitor } from './monitors';

// Monitors as the Worker returns them, for the dashboard tests.
export const listMonitor = (id: number, overrides: Partial<ListMonitor> = {}): ListMonitor => ({
  id,
  name: `Monitor ${id}`,
  url: `https://site${id}.example/`,
  interval_s: 60,
  tags: [],
  paused: false,
  status: 'up',
  fail_streak: 0,
  first_fail_at: null,
  last_checked_at: 1_000,
  last_ms: 120,
  last_error: null,
  created_at: 0,
  uptime_24h: 100,
  beats: [],
  ...overrides,
});

export const detailMonitor = (id: number, overrides: Partial<DetailMonitor> = {}): DetailMonitor => ({
  ...listMonitor(id),
  avg_ms_24h: 138,
  uptime_30d: 99.95,
  beats_24h: [],
  ...overrides,
});

export const beat = (t: number, ok = true, ms: number | null = 100): Beat => ({ t, ok, ms });

export const failedBeat = (t: number, reason = 'HTTP 503'): DetailBeat => ({ t, ok: false, ms: null, reason });
