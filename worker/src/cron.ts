import { sendAlerts } from './alerts';
import { deleteOldHours, runChecks } from './checks';
import { sendPush } from './ntfy';
import { weeklySummary } from './summary';

const DAY_S = 86_400;
const MONDAY = 1;
/** Monday 08:00 SAST. */
const WEEKLY_AT_S = 6 * 3600;

/** True during the first minute of a UTC day, the 00:00 UTC run. */
const isMidnightUtc = (now: number) => now % DAY_S < 60;

/** True during the first minute of Monday 06:00 UTC. A missed run is not made up. */
const isWeeklySummaryTime = (now: number) =>
  new Date(now * 1000).getUTCDay() === MONDAY && now % DAY_S >= WEEKLY_AT_S && now % DAY_S < WEEKLY_AT_S + 60;

/** The work of one cron run. `scheduledTime` is in milliseconds, as the cron event gives it. */
export async function runCron(env: Cloudflare.Env, scheduledTime: number): Promise<void> {
  const now = Math.floor(scheduledTime / 1000);

  // The results are stored before any push goes out, so a failing ntfy cannot lose them.
  const outcomes = await runChecks(env.DB, now);
  await sendAlerts(env, outcomes);

  if (isMidnightUtc(now)) await deleteOldHours(env.DB, now);

  if (isWeeklySummaryTime(now)) {
    const summary = await weeklySummary(env.DB, now);
    if (summary) await sendPush(env, summary);
  }
}
