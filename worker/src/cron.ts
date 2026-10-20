import { deleteOldHours, runChecks } from './checks';

const DAY_S = 86_400;

/** True during the first minute of a UTC day, the 00:00 UTC run. */
const isMidnightUtc = (now: number) => now % DAY_S < 60;

/** The work of one cron run. `scheduledTime` is in milliseconds, as the cron event gives it. */
export async function runCron(env: Cloudflare.Env, scheduledTime: number): Promise<void> {
  const now = Math.floor(scheduledTime / 1000);
  await runChecks(env.DB, now);
  if (isMidnightUtc(now)) await deleteOldHours(env.DB, now);
}
