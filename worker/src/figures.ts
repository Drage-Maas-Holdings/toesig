import { type Monitor, type MonitorRow, toMonitor } from './monitors';

const HOUR_S = 3600;

export interface Beat {
  t: number;
  ok: boolean;
  ms: number | null;
}

export interface DetailBeat extends Beat {
  reason: string | null;
}

export type ListMonitor = Monitor & { uptime_24h: number | null; beats: Beat[] };
export type DetailMonitor = ListMonitor & { avg_ms_24h: number | null; uptime_30d: number | null; beats_24h: DetailBeat[] };

export interface Counters {
  checks: number | null;
  up: number | null;
  timed: number | null;
  total_ms: number | null;
}

interface BeatsRow {
  hour: number;
  beats: string;
}

// The summary queries read only counter columns, and the beats queries only the hours they show. A window
// of W hours is the current hour's row and the W before it, so it is accurate to the hour.
export const COUNTERS = `SELECT SUM(checks) AS checks, SUM(up) AS up, SUM(timed) AS timed, SUM(total_ms) AS total_ms
  FROM check_hours WHERE monitor_id = ?1 AND hour >= ?2 AND hour <= ?3`;
const BEATS = 'SELECT hour, beats FROM check_hours WHERE monitor_id = ?1 AND hour >= ?2 AND hour <= ?3 ORDER BY hour';

export const currentHour = (now: number) => now - (now % HOUR_S);

/** Up checks as a percentage with two decimals, or null when the window has no checks. */
export const uptime = (c: Counters): number | null => (c.checks ? Math.round(((c.up ?? 0) / c.checks) * 10_000) / 100 : null);

/** Expands stored `[second, ok, ms, reason?]` entries to absolute times, keeping those after `since`. */
function expandBeats(rows: BeatsRow[], since: number): DetailBeat[] {
  const beats: DetailBeat[] = [];
  for (const row of rows) {
    for (const [second, ok, ms, reason] of JSON.parse(row.beats) as [number, number, number | null, string?][]) {
      const t = row.hour + second;
      if (t > since) beats.push({ t, ok: ok === 1, ms, reason: reason ?? null });
    }
  }
  return beats;
}

const withoutReason = ({ t, ok, ms }: DetailBeat): Beat => ({ t, ok, ms });

/** Adds `uptime_24h` and the last 2 hours of `beats` to every monitor, with one batch for all of them. */
export async function addListFigures(db: D1Database, monitors: Monitor[], now: number): Promise<ListMonitor[]> {
  if (monitors.length === 0) return [];
  const cur = currentHour(now);
  const results = await db.batch(
    monitors.flatMap((m) => [
      db.prepare(COUNTERS).bind(m.id, cur - 24 * HOUR_S, cur),
      db.prepare(BEATS).bind(m.id, cur - 2 * HOUR_S, cur),
    ]),
  );
  return monitors.map((monitor, i) => ({
    ...monitor,
    uptime_24h: uptime(results[2 * i].results[0] as unknown as Counters),
    beats: expandBeats(results[2 * i + 1].results as unknown as BeatsRow[], now - 2 * HOUR_S).map(withoutReason),
  }));
}

/** One monitor with every figure, or null for an unknown id. One batch, 1 + 25 + 25 + 721 rows read at most. */
export async function getDetail(db: D1Database, id: number, now: number): Promise<DetailMonitor | null> {
  const cur = currentHour(now);
  const [monitorResult, day, month, beatRows] = await db.batch([
    db.prepare('SELECT * FROM monitors WHERE id = ?').bind(id),
    db.prepare(COUNTERS).bind(id, cur - 24 * HOUR_S, cur),
    db.prepare(COUNTERS).bind(id, cur - 720 * HOUR_S, cur),
    db.prepare(BEATS).bind(id, cur - 24 * HOUR_S, cur),
  ]);
  const row = monitorResult.results[0] as unknown as MonitorRow | undefined;
  if (!row) return null;

  const counters24 = day.results[0] as unknown as Counters;
  const beats24 = expandBeats(beatRows.results as unknown as BeatsRow[], now - 24 * HOUR_S);
  return {
    ...toMonitor(row),
    uptime_24h: uptime(counters24),
    beats: beats24.filter((b) => b.t > now - 2 * HOUR_S).map(withoutReason),
    avg_ms_24h: counters24.timed ? Math.round((counters24.total_ms ?? 0) / counters24.timed) : null,
    uptime_30d: uptime(month.results[0] as unknown as Counters),
    beats_24h: beats24,
  };
}
