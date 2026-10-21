import pkg from '../package.json';
import { type Monitor, type MonitorRow, toMonitor } from './monitors';
import { nextState, type Transition } from './state';

const TIMEOUT_MS = 10_000;
/** The cron fires on the minute, so a monitor counts as due this many seconds early. */
const DUE_SLACK_S = 5;
const HOUR_S = 3600;
const RETENTION_S = 30 * 86_400;

export interface CheckResult {
  ok: boolean;
  /** Response time in milliseconds, null when there was no response. */
  ms: number | null;
  /** Why the check failed, null when it passed. */
  reason: string | null;
}

export interface CheckOutcome {
  monitor: Monitor;
  result: CheckResult;
  transition: Transition;
}

/** GETs a URL the way a browser would and reports whether the final response is a 2xx within 10 seconds. */
export async function checkUrl(url: string): Promise<CheckResult> {
  const started = Date.now();
  try {
    const response = await globalThis.fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { 'User-Agent': `toesig-monitor/${pkg.version}` },
    });
    const ms = Date.now() - started;
    await response.body?.cancel();
    if (response.status >= 200 && response.status <= 299) return { ok: true, ms, reason: null };
    return { ok: false, ms, reason: `HTTP ${response.status}` };
  } catch (err) {
    if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      return { ok: false, ms: null, reason: 'Timed out after 10 s' };
    }
    return { ok: false, ms: null, reason: `Could not connect: ${err instanceof Error ? err.message : String(err)}` };
  }
}

async function dueMonitors(db: D1Database, now: number): Promise<Monitor[]> {
  const { results } = await db
    .prepare('SELECT * FROM monitors WHERE paused = 0 AND (last_checked_at IS NULL OR last_checked_at + interval_s <= ?)')
    .bind(now + DUE_SLACK_S)
    .all<MonitorRow>();
  return results.map(toMonitor);
}

// One row per monitor per hour. A new hour inserts it, later checks in the hour add to it. The row is
// written only while the monitor still exists, is not paused and has the URL that was checked.
const ADD_TO_HOUR = `
  INSERT INTO check_hours (monitor_id, hour, checks, up, timed, total_ms, beats)
  SELECT ?1, ?2, 1, ?3, ?4, ?5, json_array(json(?6))
  WHERE EXISTS (SELECT 1 FROM monitors WHERE id = ?1 AND paused = 0 AND url = ?7)
  ON CONFLICT (monitor_id, hour) DO UPDATE SET
    checks   = check_hours.checks + 1,
    up       = check_hours.up + excluded.up,
    timed    = check_hours.timed + excluded.timed,
    total_ms = check_hours.total_ms + excluded.total_ms,
    beats    = json_insert(check_hours.beats, '$[#]', json(?6))`;

const UPDATE_MONITOR = `
  UPDATE monitors
  SET last_checked_at = ?1, last_ms = ?2, last_error = ?3, status = ?4, fail_streak = ?5, first_fail_at = ?6
  WHERE id = ?7 AND paused = 0 AND url = ?8`;

function writes(db: D1Database, { monitor, result, transition }: CheckOutcome, now: number): D1PreparedStatement[] {
  const hour = now - (now % HOUR_S);
  const second = now - hour;
  const beat = result.ok ? [second, 1, result.ms] : [second, 0, result.ms, result.reason];
  return [
    db.prepare(ADD_TO_HOUR).bind(monitor.id, hour, result.ok ? 1 : 0, result.ms === null ? 0 : 1, result.ms ?? 0, JSON.stringify(beat), monitor.url),
    db
      .prepare(UPDATE_MONITOR)
      .bind(now, result.ms, result.reason, transition.status, transition.fail_streak, transition.first_fail_at, monitor.id, monitor.url),
  ];
}

/**
 * Checks every due monitor at once and stores all the results in one batch. `now` is the cron's scheduled
 * time in Unix seconds. Returns the outcomes that were stored, so the caller sends only their pushes.
 */
export async function runChecks(db: D1Database, now: number): Promise<CheckOutcome[]> {
  const due = await dueMonitors(db, now);
  if (due.length === 0) return [];

  const outcomes = await Promise.all(
    due.map(async (monitor): Promise<CheckOutcome> => {
      const result = await checkUrl(monitor.url);
      return { monitor, result, transition: nextState(monitor, result.ok, now) };
    }),
  );
  const results = await db.batch(outcomes.flatMap((outcome) => writes(db, outcome, now)));
  // The monitor update is the second statement of each pair. It changes no row when the monitor was
  // deleted, paused or given a new URL meanwhile, and then the result and its push are dropped.
  return outcomes.filter((_, i) => results[2 * i + 1].meta.changes > 0);
}

/** Deletes the hour rows that ended more than 30 days before `now` (Unix seconds). */
export async function deleteOldHours(db: D1Database, now: number): Promise<void> {
  await db.prepare('DELETE FROM check_hours WHERE hour + ? < ?').bind(HOUR_S, now - RETENTION_S).run();
}
