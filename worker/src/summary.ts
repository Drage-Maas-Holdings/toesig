import { COUNTERS, type Counters, currentHour, uptime } from './figures';
import { listMonitors } from './monitors';
import { MESSAGE_LIMIT, type Push } from './push';

const HOUR_S = 3600;
/** 7 days of hour rows: the current hour and the 167 before it. */
const WEEK_HOURS = 168;

/** Splits lines into messages of at most Pushover's limit, keeping every line whole. */
function splitMessages(lines: string[]): string[] {
  const out: string[] = [];
  let current = '';
  for (const line of lines) {
    const next = current === '' ? line : `${current}\n${line}`;
    if (next.length > MESSAGE_LIMIT && current !== '') {
      out.push(current);
      current = line;
    } else {
      current = next;
    }
  }
  if (current !== '') out.push(current);
  return out;
}

/** The weekly pushes, with each monitor's uptime over the last 7 days. Empty when there are no monitors. */
export async function weeklySummary(db: D1Database, now: number): Promise<Push[]> {
  const monitors = await listMonitors(db);
  if (monitors.length === 0) return [];

  const cur = currentHour(now);
  const results = await db.batch(monitors.map((m) => db.prepare(COUNTERS).bind(m.id, cur - (WEEK_HOURS - 1) * HOUR_S, cur)));
  const lines = monitors.map((monitor, i) => {
    const percent = uptime(results[i].results[0] as unknown as Counters);
    return `${monitor.name}: ${percent === null ? 'no checks' : `${percent}%`}`;
  });
  const bodies = splitMessages(lines);
  return bodies.map((body, i) => ({
    title: bodies.length > 1 ? `Weekly uptime (${i + 1} of ${bodies.length})` : 'Weekly uptime',
    priority: 'default',
    body,
  }));
}
