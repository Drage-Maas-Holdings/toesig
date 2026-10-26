import { COUNTERS, type Counters, currentHour, uptime } from './figures';
import { listMonitors } from './monitors';
import type { Push } from './ntfy';

const HOUR_S = 3600;
/** 7 days of hour rows: the current hour and the 167 before it. */
const WEEK_HOURS = 168;

/** The weekly push, with each monitor's uptime over the last 7 days. Null when there are no monitors. */
export async function weeklySummary(db: D1Database, now: number): Promise<Push | null> {
  const monitors = await listMonitors(db);
  if (monitors.length === 0) return null;

  const cur = currentHour(now);
  const results = await db.batch(monitors.map((m) => db.prepare(COUNTERS).bind(m.id, cur - (WEEK_HOURS - 1) * HOUR_S, cur)));
  const lines = monitors.map((monitor, i) => {
    const percent = uptime(results[i].results[0] as unknown as Counters);
    return `${monitor.name}: ${percent === null ? 'no checks' : `${percent}%`}`;
  });
  return { title: 'Weekly uptime', priority: 'default', tags: 'bar_chart', body: lines.join('\n') };
}
